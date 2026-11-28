// Speech to text for the hands-free voice mode (listener/listen.mjs runs this tool).
// Apple's Speech framework, on this Mac only (requiresOnDeviceRecognition): nothing goes to a
// server. Listens on one microphone and prints one JSON line per utterance, after a short
// pause:
//
//   {"ready": "<microphone>"}   listening (again, after the microphone came back)
//   {"waiting": "<microphone>"} the microphone is not connected; listens once it is
//   {"text": "<utterance>"}     after each pause in speech
//   {"error": "<message>"}      fatal (then exits) or a hiccup (tries again)
//
// Reads "pause" and "resume" lines on stdin (while the Mac speaks a reply).
//
//   listen [--mic <part of name>] [--locale de-DE] [--pause <seconds>]   (no --mic: the system default input)
//   listen --list-mics

import AVFoundation
import CoreAudio
import Foundation
import Speech

setvbuf(stdout, nil, _IOLBF, 0)

func emit(_ key: String, _ value: String) {
  if let data = try? JSONSerialization.data(withJSONObject: [key: value]), let line = String(data: data, encoding: .utf8) {
    print(line)
  }
}

func fail(_ message: String) -> Never {
  emit("error", message)
  exit(1)
}

func option(_ name: String) -> String? {
  let args = CommandLine.arguments
  guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
  return args[i + 1]
}

// The audio devices with input channels: (id, name).
func inputDevices() -> [(AudioDeviceID, String)] {
  var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr else { return [] }
  var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
  guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &ids) == noErr else { return [] }
  return ids.compactMap { id in
    var streams = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreamConfiguration, mScope: kAudioDevicePropertyScopeInput, mElement: kAudioObjectPropertyElementMain)
    var bytes: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(id, &streams, 0, nil, &bytes) == noErr, bytes > 0 else { return nil }
    let buffer = UnsafeMutableRawPointer.allocate(byteCount: Int(bytes), alignment: MemoryLayout<AudioBufferList>.alignment)
    defer { buffer.deallocate() }
    guard AudioObjectGetPropertyData(id, &streams, 0, nil, &bytes, buffer) == noErr else { return nil }
    let channels = UnsafeMutableAudioBufferListPointer(buffer.assumingMemoryBound(to: AudioBufferList.self)).reduce(0) { $0 + Int($1.mNumberChannels) }
    guard channels > 0 else { return nil }
    var nameAddress = AudioObjectPropertyAddress(mSelector: kAudioObjectPropertyName, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var name: Unmanaged<CFString>?
    var nameSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    guard AudioObjectGetPropertyData(id, &nameAddress, 0, nil, &nameSize, &name) == noErr, let cfName = name else { return nil }
    return (id, cfName.takeRetainedValue() as String)
  }
}

func defaultInputId() -> AudioDeviceID {
  var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultInputDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
  var id = AudioDeviceID(0)
  var size = UInt32(MemoryLayout<AudioDeviceID>.size)
  AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &id)
  return id
}

if CommandLine.arguments.contains("--list-mics") {
  for (_, name) in inputDevices() { print(name) }
  exit(0)
}

let localeId = option("--locale") ?? "de-DE"
let pauseSeconds = Double(option("--pause") ?? "") ?? 1.0
guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)) else { fail("no speech recognizer for \(localeId)") }
guard recognizer.supportsOnDeviceRecognition else {
  fail("on-device speech recognition for \(localeId) is not available on this Mac (System Settings > Keyboard > Dictation, add the language)")
}

// The microphone: the first whose name contains --mic, else the system default input.
let wantedMic = option("--mic")
func currentMic() -> (AudioDeviceID, String)? {
  let devices = inputDevices()
  if let wantedMic { return devices.first { $0.1.localizedCaseInsensitiveContains(wantedMic) } }
  let id = defaultInputId()
  return devices.first { $0.0 == id }
}

// The current recognition. Touched on the main queue, except request, which the audio tap
// reads under the lock.
let lock = NSLock()
var request: SFSpeechAudioBufferRecognitionRequest?
var task: SFSpeechRecognitionTask?
var generation = 0 // callbacks of an earlier task are ignored
var heard = ""
var lastChange = Date()
var paused = false

func startRecognition() {
  generation += 1
  let mine = generation
  heard = ""
  let next = SFSpeechAudioBufferRecognitionRequest()
  next.shouldReportPartialResults = true
  next.requiresOnDeviceRecognition = true
  next.addsPunctuation = false
  lock.withLock { request = next }
  task = recognizer.recognitionTask(with: next) { result, error in
    DispatchQueue.main.async {
      guard mine == generation, !paused else { return }
      if let result {
        let text = result.bestTranscription.formattedString
        if text != heard {
          heard = text
          lastChange = Date()
        }
        if result.isFinal { finishUtterance() }
      } else if error != nil {
        // E.g. no speech for a while: start over, after a second when nothing was heard (an
        // error that repeats at once would otherwise spin).
        if !heard.isEmpty { return finishUtterance() }
        stopRecognition()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
          if task == nil, !paused, engine != nil { startRecognition() }
        }
      }
    }
  }
}

func stopRecognition() {
  generation += 1
  lock.withLock {
    request?.endAudio()
    request = nil
  }
  task?.cancel()
  task = nil
}

func finishUtterance() {
  let text = heard.trimmingCharacters(in: .whitespacesAndNewlines)
  stopRecognition()
  if !text.isEmpty { emit("text", text) }
  if !paused, engine != nil { startRecognition() }
}

// The audio, rebuilt whenever the microphone goes away, comes back or changes its format
// (AirPods: Bluetooth drops, the case, the switch to the headset profile).
var engine: AVAudioEngine?
var engineDevice: AudioDeviceID?
var waiting = false
var restartPending = false

func stopAudio() {
  guard let old = engine else { return }
  NotificationCenter.default.removeObserver(old)
  old.inputNode.removeTap(onBus: 0)
  old.stop()
  engine = nil
  engineDevice = nil
}

func scheduleRestart(after seconds: Double = 1.5) {
  guard !restartPending else { return }
  restartPending = true
  DispatchQueue.main.asyncAfter(deadline: .now() + seconds) {
    restartPending = false
    startAudio()
  }
}

func startAudio() {
  stopAudio()
  stopRecognition() // the next words go to a new request, in the new format
  guard let (id, name) = currentMic() else {
    if !waiting {
      waiting = true
      emit("waiting", "\(wantedMic ?? "a microphone") (connected: \(inputDevices().map { $0.1 }.joined(separator: ", ")))")
    }
    return // a device change starts it again
  }
  let next = AVAudioEngine()
  var device = id
  if wantedMic != nil {
    guard let unit = next.inputNode.audioUnit,
          AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &device, UInt32(MemoryLayout<AudioDeviceID>.size)) == noErr
    else { emit("error", "cannot use the microphone \(name), trying again"); return scheduleRestart(after: 3) }
  }
  let format = next.inputNode.outputFormat(forBus: 0)
  guard format.sampleRate > 0 else { emit("error", "the microphone \(name) delivers no audio yet, trying again"); return scheduleRestart(after: 3) }
  next.inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
    lock.withLock { request?.append(buffer) }
  }
  next.prepare()
  do { try next.start() } catch {
    next.inputNode.removeTap(onBus: 0)
    emit("error", "cannot start the microphone \(name) (\(error.localizedDescription)), trying again")
    return scheduleRestart(after: 3)
  }
  engine = next
  engineDevice = id
  waiting = false
  // The engine stops by itself when the device's configuration changes.
  NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: next, queue: .main) { _ in
    if engine === next, !next.isRunning { scheduleRestart() }
  }
  if !paused { startRecognition() }
  emit("ready", name)
}

// Devices come and go (and the default input changes): restart when the microphone in use
// is gone or another one is now the right one.
func watchDevices() {
  for selector in [kAudioHardwarePropertyDevices, kAudioHardwarePropertyDefaultInputDevice] {
    var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, DispatchQueue.main) { _, _ in
      if currentMic()?.0 != engineDevice { scheduleRestart() }
    }
  }
}

func run() {
  watchDevices()
  startAudio()

  // A pause in speech ends the utterance.
  Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { _ in
    if !paused, !heard.isEmpty, Date().timeIntervalSince(lastChange) >= pauseSeconds { finishUtterance() }
  }

  Thread.detachNewThread {
    while let line = readLine() {
      DispatchQueue.main.async {
        switch line.trimmingCharacters(in: .whitespaces) {
        case "pause":
          paused = true
          stopRecognition()
        case "resume":
          if paused {
            paused = false
            if engine != nil { startRecognition() }
          }
        default: break
        }
      }
    }
    exit(0) // stdin closed: the launcher is gone
  }
}

SFSpeechRecognizer.requestAuthorization { status in
  DispatchQueue.main.async {
    guard status == .authorized else { fail("speech recognition is not allowed (System Settings > Privacy & Security > Speech Recognition)") }
    AVCaptureDevice.requestAccess(for: .audio) { granted in
      DispatchQueue.main.async {
        guard granted else { fail("the microphone is not allowed (System Settings > Privacy & Security > Microphone)") }
        run()
      }
    }
  }
}

RunLoop.main.run() // not dispatchMain(): the pause timer needs a run loop

// Speech to text for the hands-free voice mode (listener/listen.mjs runs this tool).
// Apple's Speech framework, on this Mac only (requiresOnDeviceRecognition): nothing goes to a
// server. Listens on one microphone and prints one JSON line per utterance, after a short
// pause:
//
//   {"ready": "<microphone>"}   once listening
//   {"text": "<utterance>"}     after each pause in speech
//   {"error": "<message>"}      fatal (then exits) or a hiccup (keeps listening)
//
// Reads "pause" and "resume" lines on stdin (while the Mac speaks a reply).
//
//   listen [--mic <part of name>] [--locale de-DE] [--pause <seconds>]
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

let devices = inputDevices()
if CommandLine.arguments.contains("--list-mics") {
  for (_, name) in devices { print(name) }
  exit(0)
}

let localeId = option("--locale") ?? "de-DE"
let pauseSeconds = Double(option("--pause") ?? "") ?? 1.0
guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)) else { fail("no speech recognizer for \(localeId)") }
guard recognizer.supportsOnDeviceRecognition else {
  fail("on-device speech recognition for \(localeId) is not available on this Mac (System Settings > Keyboard > Dictation, add the language)")
}

let engine = AVAudioEngine()
var micName: String
if let wanted = option("--mic") {
  guard let (id, name) = devices.first(where: { $0.1.localizedCaseInsensitiveContains(wanted) }) else {
    fail("no microphone matches \"\(wanted)\"; known: \(devices.map { $0.1 }.joined(separator: ", "))")
  }
  var device = id
  guard let unit = engine.inputNode.audioUnit,
        AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &device, UInt32(MemoryLayout<AudioDeviceID>.size)) == noErr
  else { fail("cannot use the microphone \(name)") }
  micName = name
} else {
  let id = defaultInputId()
  micName = devices.first { $0.0 == id }?.1 ?? "system default"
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
        // E.g. no speech for a while: start over.
        finishUtterance()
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
  if !paused { startRecognition() }
}

func run() {
  let input = engine.inputNode
  let format = input.outputFormat(forBus: 0)
  guard format.sampleRate > 0 else { fail("the microphone \(micName) delivers no audio") }
  input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
    lock.withLock { request?.append(buffer) }
  }
  engine.prepare()
  do { try engine.start() } catch { fail("cannot start the microphone \(micName): \(error.localizedDescription)") }
  startRecognition()
  emit("ready", micName)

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
            startRecognition()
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

dispatchMain()

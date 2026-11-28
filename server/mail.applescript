-- Apple Mail for the voice commands (server/mail.mjs runs this with osascript):
--
--   osascript mail.applescript up|down|status|trash|folders
--   osascript mail.applescript move <exact folder name>
--
-- up and down press the arrow keys in Mail's message list (Mail must show its main window
-- with the focus in the list). trash and move first move the selection on (down), then
-- delete the message that was selected (Mail's delete: to the Trash) or move it to the
-- folder of that message's account. Selecting a message by script is not reliable in
-- "All Inboxes", so this never does it, and it never opens a message window.
--
-- The answer's first line is "ok" or "error: <why>". After "ok": the number of selected
-- messages, then the sender's name and the subject of the first one (for the spoken reply
-- on this Mac only); for folders, the mailbox names of the selected message's account.

on oneLine(t)
	set AppleScript's text item delimiters to {return, linefeed}
	set parts to text items of t
	set AppleScript's text item delimiters to " "
	set t to parts as text
	set AppleScript's text item delimiters to ""
	return t
end oneLine

on selectedMails()
	tell application "Mail"
		if (count of message viewers) = 0 then return {}
		set s to selected messages of message viewer 1
		if s is missing value then return {}
		return s
	end tell
end selectedMails

on currentMail()
	set s to my selectedMails()
	if (count of s) = 0 then return "ok" & linefeed & "0"
	tell application "Mail"
		set m to item 1 of s
		set who to extract name from (sender of m)
		set subj to subject of m
	end tell
	return "ok" & linefeed & ((count of s) as text) & linefeed & my oneLine(who) & linefeed & my oneLine(subj)
end currentMail

-- Presses a key in Mail, then gives the front back to the app that had it.
on press(code)
	tell application "System Events" to set previous to name of first application process whose frontmost is true
	tell application "Mail" to activate
	delay 0.2
	tell application "System Events" to key code code
	delay 0.3
	if previous is not "Mail" then
		try
			tell application "System Events" to set frontmost of application process previous to true
		end try
	end if
end press

on run argv
	set what to item 1 of argv
	if not (application "Mail" is running) then return "error: Mail is not open"
	if what is "status" then return my currentMail()
	if what is in {"up", "down"} then
		if what is "up" then
			my press(126)
		else
			my press(125)
		end if
		return my currentMail()
	end if

	set s to my selectedMails()
	if (count of s) = 0 then return "error: no mail is selected"
	if (count of s) > 1 then return "error: " & (count of s) & " mails are selected"
	set m to item 1 of s
	tell application "Mail" to set boxes to every mailbox of account of mailbox of m

	if what is "folders" then
		set names to {}
		tell application "Mail"
			repeat with b in boxes
				set end of names to name of b
			end repeat
		end tell
		set AppleScript's text item delimiters to linefeed
		set answer to "ok" & linefeed & (names as text)
		set AppleScript's text item delimiters to ""
		return answer
	end if

	if what is "trash" then
		my press(125)
		tell application "Mail" to delete m
		delay 0.3
		return my currentMail()
	end if

	if what is "move" then
		set wanted to item 2 of argv
		set targets to {}
		tell application "Mail"
			repeat with b in boxes
				considering case
					if name of b is wanted then set end of targets to contents of b
				end considering
			end repeat
		end tell
		if (count of targets) is not 1 then return "error: " & (count of targets) & " folders are named " & wanted
		my press(125)
		tell application "Mail" to move m to item 1 of targets
		delay 0.3
		return my currentMail()
	end if

	return "error: unknown action " & what
end run

-- Types a prompt into Jan's Claude Code session in a VS Code terminal, as if he typed it
-- (listener/claude.mjs runs this; only the wake-word listener does):
--
--   osascript claude.applescript <prompt> <window folder> <terminal name> [dry]
--
-- Raises the one VS Code window whose title is the folder (or ends with "— folder"), focuses
-- the terminal by name through Quick Open ("term <name>"), pastes the prompt and presses
-- Return. Then it gives the clipboard and the front back. "dry" checks the window only.
-- The answer is "ok" or "error: <why>".

on run argv
	set promptText to item 1 of argv
	set folderName to item 2 of argv
	set terminalName to item 3 of argv
	set dry to (count of argv) > 3 and item 4 of argv is "dry"
	if not (application "Visual Studio Code" is running) then return "error: VS Code is not open"

	tell application "System Events"
		set previous to name of first application process whose frontmost is true
		set targets to {}
		tell process "Code"
			repeat with w in windows
				set t to name of w
				if t is folderName or t ends with ("— " & folderName) or t ends with ("- " & folderName) then set end of targets to w
			end repeat
		end tell
	end tell
	if (count of targets) is not 1 then return "error: " & (count of targets) & " VS Code windows for " & folderName
	if dry then return "ok"

	try
		set saved to the clipboard as record
	on error
		set saved to missing value
	end try
	tell application "Visual Studio Code" to activate
	tell application "System Events"
		perform action "AXRaise" of item 1 of targets
		delay 0.3
		keystroke "p" using command down
		delay 0.3
		keystroke "term " & terminalName
		delay 0.6
		key code 36 -- Return: the terminal
		delay 0.4
		if name of first application process whose frontmost is true is not "Code" then return "error: VS Code lost the focus"
		-- Quick Open matches loosely: paste only when the focus is in the terminal of that
		-- name (its accessibility label, e.g. "Terminal 2, claude"), never into a shell or editor.
		set label to ""
		try
			tell process "Code" to set label to (value of attribute "AXDescription" of (value of attribute "AXFocusedUIElement")) as text
		end try
		if label does not contain "Terminal" or label does not contain terminalName then
			key code 53 -- Escape
			return "error: the terminal " & terminalName & " did not get the focus"
		end if
		set the clipboard to promptText
		keystroke "v" using command down
		delay 0.3
		key code 36 -- Return: send the prompt
		delay 0.3
	end tell
	if saved is not missing value then
		try
			set the clipboard to saved
		end try
	end if
	if previous is not "Code" then
		try
			tell application "System Events" to set frontmost of application process previous to true
		end try
	end if
	return "ok"
end run

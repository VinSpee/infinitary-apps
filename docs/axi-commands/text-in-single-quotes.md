# Text in single quotes

A shell changes nothing inside single quotes,
so each call template served to a crewmate's shell puts its text placeholders in them (`TemplateQuote`,
`verbCallTemplate`),
and a placeholder's words hold no apostrophe.
One line under the templates says to keep text in single quotes and to send long text, or words from outside, as a file (`SHELL_TEXT_LINE`); a builder's shorter note says it too.
The gate refuses a line whose shell would still change that text ([the action gate](../action-gate.md), "Text the shell would change").

A template read through the command tool keeps double quotes: that tool runs no shell, refuses what one would fill in by itself, and takes a sentence's apostrophe as it is.

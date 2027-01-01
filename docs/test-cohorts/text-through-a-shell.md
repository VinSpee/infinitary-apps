# Text through a shell

`src/core/policy/shellText.integration.test.ts` starts a real bash, and a real zsh where there is one, six times each and has each fill in about 200,000 short app command lines,
in the 60 s each of its cases is given (Mac whole file 16 to 23 s with the computer busy).
It compares the text each line hands the command with the reading of `changedText`, and skips on Windows.

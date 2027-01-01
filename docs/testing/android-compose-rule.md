# The Compose test rule on an emulator

Repo rule: this is how this repository's Android tests run the app, and no app behavior reads it.

A test that runs the app under a Compose test rule takes `createAndroidComposeRule` from `androidx.compose.ui.test.junit4.v2`.
That rule queues the app's effects and runs them on the UI thread, where the app itself runs them.

The older rule, `androidx.compose.ui.test.junit4.createAndroidComposeRule`,
continues an effect on whichever thread finished its work.
Settings builds its pages in a script sandbox with a thread of its own,
so the effect that waited for a page went on there, and so did the recomposer it woke.
The recomposer then asks the rule's clock for a frame.
When the UI thread moves that clock on before the asking thread has suspended,
the whole frame, its layout included, runs on the sandbox's thread.
A draw on the UI thread meanwhile ends the test with "Detected multithreaded access to SnapshotStateObserver",
whose `previousThreadId` is the sandbox's thread.
The test's own reads of the screen play no part in it.

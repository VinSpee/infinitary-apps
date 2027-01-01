# Undo after a tapped choice

A tapped choice, Got it and Done wait 4 seconds as a thrown choice or a menu row does (`PressHold`), whether **Swipe to decide** is on or off.
The iPhone's rules say what waits and what goes at once (`docs/ios.md`, "Cards on the phone").

The next choice on another card, a press that goes at once and opening the menu send the waiting choice first, as leaving the app does.
A reply typed on another card or another tab leaves it waiting.
A tapped card leaves and comes back with a cut, in the row and the deck alike.

`CardPressWaitTest` covers a tapped choice with the switch off, and the `cards-undo` part (`CardsUndoJourney`) the iPhone journey's steps on a phone and a tablet.

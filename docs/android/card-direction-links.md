# A standing direction's id on a card

A standing direction's id in a card's body is a link, as on the iPhone (`docs/knowledge.md`, "Directions a card names").
A tap, or Enter on it, shows the direction's id, facts and whole words in a popover by the link (`CardDirectionPopover`), whose window lies over Home and scrolls long words inside itself.
Open in Knowledge there puts the Knowledge browser up on Home at that direction, and is absent while the computer serves no Knowledge panel (`PanelsModel.opensDirection`).
Escape, Back or a tap outside closes it, and Enter presses its button.

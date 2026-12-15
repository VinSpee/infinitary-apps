package com.getinfinitary.kit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A Home card's kept place (`docs/android.md`, "Home"): a turn of the phone keeps the card's place (INF-13708, filed from
 * INF-13689's emulator reading, where a dark look and a turn and back moved a card read at its Send 98 px).
 *
 * Bounded checks: every layout of a card's content up to a bound, its head, body and foot, and every scroll the card can
 * take in it, each held to the rule worked out from the layout alone. A length step stands for any number of pixels.
 */
class PhoneCardScrollTest {
    @Test fun aPlaceShownInTheLayoutItWasReadInIsTheScrollItWasReadAt() {
        var cases = 0
        layouts(SAME_BOUND) { top, foot, end, reach ->
            for (scroll in 0..reach) {
                cases++
                val place = PhoneCardScroll.at(scroll, top, foot, end, reach)
                assertEquals("body $top..$foot, content $end, reach $reach, read at $scroll as $place", scroll, place.scroll(top, foot, end, reach))
            }
        }
        assertTrue("the bound reached the cases it names: $cases", cases > 1_000_000)
    }

    @Test fun aPlaceShownInAnotherLayoutPutsTheSamePartAtTheViewsTopInTheSameOrder() {
        var cases = 0
        layouts(TURN_BOUND) { top, foot, end, reach ->
            val places = (0..reach).map { PhoneCardScroll.at(it, top, foot, end, reach) }
            layouts(TURN_BOUND) { top2, foot2, end2, reach2 ->
                var last = 0
                places.forEachIndexed { scroll, place ->
                    cases++
                    val shown = place.scroll(top2, foot2, end2, reach2)
                    val case = "read at $scroll in body $top..$foot, content $end, reach $reach as $place; " +
                        "shown at $shown in body $top2..$foot2, content $end2, reach $reach2"
                    assertTrue("within the card's reach: $case", shown in 0..reach2)
                    assertTrue("a later place never shows above an earlier one: $case", shown >= last)
                    last = shown
                    // The read part, where the view's top edge stood: the end, or the head, body or foot above, in or under the body.
                    val part = when {
                        reach > 0 && scroll == reach -> null
                        scroll < top -> 0..top2
                        scroll < foot -> top2..foot2
                        else -> foot2..end2
                    }
                    if (part == null) assertEquals("a card at its end shows its end: $case", reach2, shown)
                    // A part the new reach stops short of shows as far as the card scrolls.
                    else if (shown != reach2) assertTrue("the same part at the view's top: $case", shown in part)
                }
            }
        }
        assertTrue("the bound reached the cases it names: $cases", cases > 1_000_000)
    }

    /**
     * Every layout up to `bound`: content `end` long, with the body inside it from `top` to `foot`, in a view at least one
     * step tall, so the card scrolls from 0 to `reach`, short of the content's end.
     */
    private fun layouts(bound: Int, each: (top: Int, foot: Int, end: Int, reach: Int) -> Unit) {
        for (end in 1..bound) for (top in 0..end) for (foot in top..end) for (reach in 0 until end) each(top, foot, end, reach)
    }

    private companion object {
        const val SAME_BOUND = 30
        const val TURN_BOUND = 9
    }
}

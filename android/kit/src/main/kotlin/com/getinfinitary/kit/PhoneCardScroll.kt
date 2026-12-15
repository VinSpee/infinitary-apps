package com.getinfinitary.kit

import kotlin.math.roundToInt

/**
 * Where a Home card's face stands in its scroller, kept with its page so a page made again shows the card where it was
 * left (docs/android.md, "Home"): a turn of the phone and a new look make the window again, and the pager makes again a
 * card it let go, each time laying the card out anew, after a turn with its body at another width.
 *
 * The scroller's content splits at the body's top and foot into the head above the body, the body and the foot under it.
 * A place is the part holding the view's top edge and how far through that part the edge stands, so a body that reflows
 * at another width brings the same part of the card back to the view's top, and a place shown in the layout it was read
 * in is the scroll it was read at. A card scrolled to its end stays at its end, where its reply and choices are.
 *
 * Every length is in the scroller's own pixels, down its content from the top: the body runs from `bodyTop` to
 * `bodyFoot`, the content ends at `end`, and the scroller moves from 0 to `reach`.
 */
data class PhoneCardScroll(val part: Part, val through: Double) {
    enum class Part { Head, Body, Foot, End }

    /** The scroll that shows this place in the given layout, within the scroller's reach. */
    fun scroll(bodyTop: Int, bodyFoot: Int, end: Int, reach: Int): Int {
        val most = maxOf(0, reach)
        val at = when (part) {
            Part.Head -> through * bodyTop
            Part.Body -> bodyTop + through * (bodyFoot - bodyTop)
            Part.Foot -> bodyFoot + through * (end - bodyFoot)
            Part.End -> return most
        }
        return at.roundToInt().coerceIn(0, most)
    }

    companion object {
        /** The place a scroller at `scroll` shows in the given layout. */
        fun at(scroll: Int, bodyTop: Int, bodyFoot: Int, end: Int, reach: Int): PhoneCardScroll = when {
            reach > 0 && scroll >= reach -> PhoneCardScroll(Part.End, 1.0)
            scroll < bodyTop -> PhoneCardScroll(Part.Head, scroll.toDouble() / bodyTop)
            scroll < bodyFoot -> PhoneCardScroll(Part.Body, (scroll - bodyTop).toDouble() / (bodyFoot - bodyTop))
            end > bodyFoot -> PhoneCardScroll(Part.Foot, (scroll - bodyFoot).toDouble() / (end - bodyFoot))
            else -> PhoneCardScroll(Part.Foot, 0.0)
        }
    }
}

package com.themedo.st.widgets

internal enum class TaskPriority(val code: Int, val caption: String, val color: Int) {
    P1(1, "High", 0xffff7169.toInt()),
    P2(5, "Medium", 0xffffae64.toInt()),
    P3(9, "Low", 0xff79adff.toInt()),
    P4(0, "Normal", 0xffc7c7cb.toInt());

    companion object {
        // The planner groups its CalDAV values as high (1–3), medium (4–6) and low (7–9).
        fun fromPlanner(value: Int) = when (value) {
            in 1..3 -> P1
            in 4..6 -> P2
            in 7..9 -> P3
            else -> P4
        }
    }
}

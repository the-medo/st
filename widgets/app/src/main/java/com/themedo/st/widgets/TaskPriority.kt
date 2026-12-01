package com.themedo.st.widgets

import android.app.Activity
import android.app.AlertDialog
import android.text.Spanned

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

internal fun chooseTaskPriority(host: Activity, current: TaskPriority, select: (TaskPriority) -> Unit) {
    val choices = TaskPriority.entries
    val labels = choices.map { level ->
        android.text.SpannableString("${level.name}   ${level.caption}").apply {
            setSpan(android.text.style.ForegroundColorSpan(level.color), 0, 2, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
    }.toTypedArray()
    AlertDialog.Builder(host).setTitle("Priority").setSingleChoiceItems(labels, choices.indexOf(current)) { dialog, index ->
        dialog.dismiss()
        select(choices[index])
    }.show()
}

package com.themedo.st.widgets

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.os.Bundle

/** Choose an existing editor without losing the installation that the widget belongs to. */
class UpcomingAddActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val connection = Connection.current(this) ?: run { finish(); return }
        if (intent.data?.getQueryParameter("origin") != connection.api) { finish(); return }
        AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert).setTitle(R.string.add_upcoming)
            .setItems(arrayOf(getString(R.string.task_choice), getString(R.string.event_choice))) { _, choice ->
                // Pairing can change while the chooser is open.
                if (Connection.current(this) == connection) {
                    if (choice == 0) startActivity(Intent(this, TaskActivity::class.java).setData(intent.data))
                    else WebLinks.open(this, connection, Kind.AGENDA.page + "?new=1")
                }
                finish()
            }
            .setNegativeButton(android.R.string.cancel) { _, _ -> finish() }
            .setOnCancelListener { finish() }.show()
    }
}

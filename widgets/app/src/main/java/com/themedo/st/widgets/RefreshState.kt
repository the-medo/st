package com.themedo.st.widgets

import android.content.Context
import android.os.Looper
import androidx.lifecycle.LiveData
import androidx.lifecycle.Observer
import androidx.work.*

/** Follow the whole unique work chain, including queued refreshes after edits. */
object RefreshState {
    private class Group(val name: String, val kinds: List<Kind>) {
        @Volatile var busy: Boolean? = null
        var generation = 0
        var work: LiveData<List<WorkInfo>>? = null
        var observer: Observer<List<WorkInfo>>? = null

        fun stopObserving() {
            observer?.let { work?.removeObserver(it) }
            work = null
            observer = null
        }

        fun show(c: Context, refreshing: Boolean) {
            if (busy == refreshing) return
            busy = refreshing
            kinds.forEach { Widgets.redraw(c, it) }
        }

        fun observe(c: Context) {
            stopObserving()
            val updates = WorkManager.getInstance(c).getWorkInfosForUniqueWorkLiveData("refresh-$name")
            val listener = Observer<List<WorkInfo>> { jobs -> show(c, jobs.any { !it.state.isFinished }) }
            work = updates
            observer = listener
            updates.observeForever(listener)
        }
    }

    private val groups = listOf(
        Group("planner", listOf(Kind.AGENDA, Kind.TASKS, Kind.UPCOMING)),
        Group("agents", listOf(Kind.AGENTS)), Group("usage", listOf(Kind.USAGE))
    )
    fun kinds(name: String?) = groups.firstOrNull { it.name == name }?.kinds.orEmpty()
    private fun group(kind: Kind) = groups.firstOrNull { kind in it.kinds }

    fun isRefreshing(kind: Kind) = group(kind)?.busy == true

    // Application-scoped observers also recover the indicator after process recreation.
    fun observe(c: Context) = groups.forEach { it.observe(c.applicationContext) }

    fun enqueue(context: Context, kind: Kind, afterWrite: Boolean, manual: Boolean) {
        val c = context.applicationContext
        val group = group(kind) ?: return
        val start = Runnable {
            // Ignore old work snapshots until this enqueue is persisted. KEEP can retain
            // an existing job, so observing only the new request ID would get stuck.
            group.stopObserving()
            val generation = ++group.generation
            group.show(c, true)
            val job = OneTimeWorkRequest.Builder(RefreshWorker::class.java)
                .setInputData(Data.Builder().putString("group", group.name).putBoolean("manual", manual).build()).build()
            try {
                val operation = WorkManager.getInstance(c).enqueueUniqueWork("refresh-${group.name}",
                    if (afterWrite) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.KEEP, job)
                operation.result.addListener({
                    if (generation == group.generation) {
                        runCatching { operation.result.get() }.onFailure { failed(c, group) }
                        group.observe(c)
                    }
                }, c.mainExecutor)
            } catch (_: Exception) {
                failed(c, group)
                group.observe(c)
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) start.run() else c.mainExecutor.execute(start)
    }

    private fun failed(c: Context, group: Group) {
        val edit = preferences(c).edit()
        group.kinds.forEach { edit.putString("error-$it", c.getString(R.string.refresh_start_failed)) }
        edit.apply()
    }
}

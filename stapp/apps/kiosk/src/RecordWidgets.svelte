<script lang="ts">
  import Icon from './Icon.svelte';
  import { agendaDays, type Entry, type Panel, type TaskProject } from './calendar';

  let { ids, records, projects, clock, online, onSaved }: {
    ids: string[]; records: Entry[]; projects?: TaskProject[]; clock: string; online: boolean; onSaved: (value: Panel) => void;
  } = $props();

  const labels = {calendar:'Calendar', tasks:'Tasks', clock:'Clock'} as const;
  const isWidget = (id: string): id is keyof typeof labels => Object.hasOwn(labels,id);
  let days = $derived(agendaDays(records));
  let tasks = $derived(records.filter(r=>r.kind==='task').sort((a,b)=>Number(a.done)-Number(b.done)));
  let editor: HTMLDialogElement;
  let selected = $state<Entry | null>(null);
  let title = $state('');
  let savingId = $state<number | string | null>(null), error = $state(''), conflict = $state(false);
  let latest = $derived(selected && records.find(r=>r.id===selected!.id));
  let rowError = $state('');
  let projectId = $state('');
  let projectMap = $derived(new Map((projects || []).map(p => [p.id, p])));
  let projectChoices = $derived([...(projects || [])].sort((a,b) => a.title.localeCompare(b.title)));

  type Schedule = { title: string; due: string; start: number; end: number; recurrence: object | null };
  let preview = $state<{ draft: string; schedule: Schedule | null; failed?: boolean } | null>(null);
  let literal = $state(false);
  let backdrop: HTMLSpanElement;
  let recognize = $derived(selected?.kind === 'task' && typeof selected.id === 'string' && !literal && !!title.trim() && title !== selected.title);
  let schedule = $derived(recognize && preview?.draft === title ? preview.schedule : null);
  let ready = $derived(!recognize || (preview?.draft === title && !preview.failed));
  $effect(() => {
    const draft = title, zone = selected?.zone;
    if (!recognize) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch('/api/planner', {method:'POST', headers:{'Content-Type':'application/json'},
          signal:controller.signal, body:JSON.stringify({action:'parse_task', args:{title:draft,zone}})});
        if (!response.ok) throw new Error();
        const value = await response.json();
        if (!controller.signal.aborted) preview = {draft,schedule:value.schedule};
      } catch {
        if (!controller.signal.aborted) preview = {draft,schedule:null,failed:true};
      }
    }, 140);
    return () => { clearTimeout(timer); controller.abort(); };
  });

  function draft(entry: Entry) {
    literal=false; preview=null; selected={...entry}; title=entry.title; projectId=entry.project_id || ''; error=''; conflict=false;
  }
  function open(entry: Entry) {
    draft(entry); editor.showModal();
  }
  async function update(entry: Entry, patch: {done:boolean} | {title:string;project_id?:string | null; due?:string; recurrence?:object | null; parse_dates?:boolean}) {
    if (savingId !== null) return;
    savingId=entry.id; error=''; rowError=''; conflict=false;
    try {
      const response=await fetch('/api/records/'+entry.id,{method:'POST', headers:{'Content-Type':'application/json'},body:JSON.stringify({version:entry.version ?? 0,...patch})});
      if (response.status===409) {
        const current=await fetch('/api/display');
        if (current.ok) onSaved(await current.json());
        conflict=true; throw new Error('This item changed on another screen.');
      }
      if (!response.ok) {
        const message = await response.text();
        throw new Error(response.status===400 && message.length<300 && !message.includes('<') ? message : 'Could not save. Check the connection and try again.');
      }
      onSaved(await response.json());
      if (editor.open) editor.close();
    } catch (cause) {
      const message=cause instanceof Error && !(cause instanceof TypeError) ? cause.message : 'Connection lost. Try again when connected.';
      if (editor.open) error=message;
      else rowError=message;
    } finally { savingId=null; }
  }
  function save() {
    if (!selected || !ready || !(schedule?.title ?? title).trim()) return;
    void update(selected, {title:(schedule?.title ?? title).trim(),
      ...(selected.kind==='task' && typeof selected.id==='string' ? {parse_dates:false} : {}),
      ...(schedule ? {due:schedule.due,recurrence:schedule.recurrence} : {}), ...(projects ? {project_id:projectId || null} : {})});
  }
</script>

<section class="widgets" class:standard={ids.join(',')==='calendar,tasks'} aria-label="Dashboard widgets">
  {#each ids as id}
    {#if isWidget(id)}
      <article class="widget">
        <div class="widget-title"><span class="widget-icon"><Icon name={id} size={19}/></span><h2>{labels[id]}</h2></div>
        <div class="record-content">
          {#if id==='calendar'}
            {#each days as day (day.key)}
              <section class="agenda-day" aria-label={day.label}>
                <h3>{day.label}</h3>
                <ul>{#each day.rows as row (row.entry.id)}
                  <li class="agenda-row"><div class="when"><time datetime={row.entry.starts || undefined}>{row.time}</time>{#if row.zone}<small title={row.entry.zone || undefined}>{row.zone}</small>{/if}</div><span>{row.entry.title}</span></li>
                {/each}</ul>
              </section>
            {:else}<p>Nothing scheduled</p>{/each}
          {:else if id==='tasks'}
            {#if rowError}<p role="alert" class="record-error">{rowError}</p>{/if}
            <ul>{#each tasks as task (task.id)}
              {@const project = task.project_id ? projectMap.get(task.project_id) : undefined}
              <li class="task-row" class:done={task.done}>
                <button class="toggle" role="checkbox" aria-checked={task.done} aria-label={(task.done ? 'Reopen ' : 'Complete ') + task.title} disabled={!online || savingId!==null} onclick={()=>update(task,{done:!task.done})}><span>{#if task.done}<Icon name="check" size={14}/>{/if}</span></button>
                <button class="entry-button" aria-label={'Edit task: '+task.title} disabled={savingId!==null} onclick={()=>open(task)}><span><span class="task-title">{task.title}</span>{#if project}<small class="task-project"><i class="project-dot" style:background={project.color} aria-hidden="true"></i>{project.title}</small>{/if}</span><Icon name="edit" size={14}/></button>
              </li>
            {:else}<li class="empty">No tasks</li>{/each}</ul>
          {:else}<p>{clock}</p>{/if}
        </div>
      </article>
    {/if}
  {/each}
</section>

<dialog class="record-dialog" bind:this={editor} aria-labelledby="record-heading" oncancel={event=>{if (savingId!==null) event.preventDefault()}}>
  {#if selected}
    <div class="dialog-head">
      <h2 id="record-heading">Edit task</h2>
      <button type="button" class="close" aria-label="Close" disabled={savingId!==null} onclick={()=>editor.close()}><Icon name="close"/></button>
    </div>
    <form onsubmit={event=>{event.preventDefault();save()}}>
      <label>Title<span class="marked-title">
        <span class="title-overlay" aria-hidden="true" bind:this={backdrop}>{#if schedule}{title.slice(0,schedule.start)}<mark>{title.slice(schedule.start,schedule.end)}</mark>{title.slice(schedule.end)}{/if}</span>
        <input required maxlength="4000" bind:value={title} oninput={()=>literal=false} onscroll={e=>backdrop.scrollLeft=e.currentTarget.scrollLeft}/>
      </span></label>
      {#if schedule || (recognize && preview?.draft===title && preview.failed)}
        <div class="schedule-help"><span>{schedule ? (schedule.recurrence ? 'Repeats · ' : 'Scheduled · ')+schedule.due : 'Date lookup unavailable'}</span>
          <button type="button" class="secondary" onclick={()=>literal=true}>Keep words in title</button></div>
      {/if}
      {#if selected.kind==='task' && projects}
        <label>Project<select bind:value={projectId} disabled={savingId!==null}>
          <option value="">No project</option>
          {#each projectChoices as project}<option value={project.id}>{project.title}{project.visible_on_screen ? '' : ' (hidden)'}</option>{/each}
        </select></label>
        {#if projectId && projectMap.get(projectId)?.visible_on_screen === false}<p class="project-help">This task will be hidden from the screen after saving.</p>{/if}
      {/if}
      {#if error}<p role="alert" class="record-error">{error}</p>{/if}
      {#if !online}<p class="record-error">Reconnect to save changes.</p>{/if}
      <div class="editor-actions">
        <button type="button" class="secondary" disabled={savingId!==null} onclick={()=>editor.close()}>Cancel</button>
        {#if conflict && latest}<button type="button" class="primary" onclick={()=>draft(latest!)}>Load latest</button>
        {:else}<button class="primary" type="submit" disabled={!online || !ready || !(schedule?.title ?? title).trim() || savingId!==null}>Save</button>{/if}
      </div>
    </form>
  {/if}
</dialog>

<style>
  .marked-title { position:relative; display:block; background:var(--card); border-radius:8px; }
  .marked-title input { position:relative; background:transparent; }
  .title-overlay { position:absolute; inset:0; overflow:hidden; padding:10px; white-space:pre; color:transparent; font:inherit; font-size:16px; border:1px solid transparent; pointer-events:none; }
  .title-overlay mark { color:transparent; background:rgba(78,180,118,.37); }
  .schedule-help { display:flex; align-items:center; gap:8px; font-size:14px; }
</style>

export function place(items, from, to, after = false) {
  const sourceIndex = items.indexOf(from);
  const targetIndex = items.indexOf(to);
  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return false;
  const next = targetIndex + Number(after) - Number(sourceIndex < targetIndex);
  if (next === sourceIndex) return false;
  items.splice(sourceIndex, 1);
  items.splice(next, 0, from);
  return true;
}

export function bindReorder(container, change) {
  let active;
  let indicator;
  const rowFor = target => {
    const row = target.closest?.('[data-reorder-id]');
    return row?.parentElement === container ? row : null;
  };
  function clearMark() {
    indicator?.classList.remove('drop-before', 'drop-after');
    indicator = undefined;
  }
  function reset() {
    clearMark();
    active?.classList.remove('dragging');
    active = undefined;
  }
  const after = (event, row) => {
    const rect = row.getBoundingClientRect();
    return event.clientY > rect.top + rect.height / 2;
  };

  container.addEventListener('dragstart', event => {
    if (!event.target.closest?.('[data-reorder-handle]')) return;
    active = rowFor(event.target);
    if (!active) return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', active.dataset.reorderId);
    active.classList.add('dragging');
  });
  container.addEventListener('dragover', event => {
    if (!active) return;
    const row = rowFor(event.target);
    clearMark();
    if (!row || row === active) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    row.classList.add(after(event, row) ? 'drop-after' : 'drop-before');
    indicator = row;
  });
  container.addEventListener('dragleave', event => {
    if (!container.contains(event.relatedTarget)) clearMark();
  });
  container.addEventListener('drop', event => {
    const row = rowFor(event.target);
    if (!active || !row || active === row) return reset();
    event.preventDefault();
    const source = active.dataset.reorderId;
    reset();
    change(source, row.dataset.reorderId, after(event, row));
  });
  container.addEventListener('dragend', reset);
  container.addEventListener('keydown', event => {
    if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key) || !event.target.closest?.('[data-reorder-handle]')) return;
    const row = rowFor(event.target);
    if (!row) return;
    const down = event.key === 'ArrowDown';
    const destination = down ? row.nextElementSibling : row.previousElementSibling;
    if (!destination?.dataset.reorderId) return;
    event.preventDefault();
    const source = row.dataset.reorderId;
    change(source, destination.dataset.reorderId, down);
    [...container.children].find(item => item.dataset.reorderId === source)?.querySelector('[data-reorder-handle]')?.focus();
  });
}

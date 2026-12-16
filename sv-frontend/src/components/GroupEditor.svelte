<script lang="ts">
  import { GroupNode, Person, RelationshipType } from '../models/PersonRelationship';
  import { Modal, ModalHeader, ModalBody, ModalFooter, Button, FormGroup, Label, Input } from '@sveltestrap/sveltestrap';
  import { startPointerReorder } from '../utils/pointerReorder';

  interface Props {
    open: boolean;
    people: Person[];
    group: GroupNode | null;
    relationshipTypes?: RelationshipType[];
    initialMemberIds?: string[];
    onGroupUpdated: (group: GroupNode) => void;
  }

  let { open = $bindable(), people, onGroupUpdated, group, relationshipTypes = [], initialMemberIds = [] }: Props = $props();

  let selectedMembers: string[] = $state([]);
  let memberError = $state('');
  let selectedType = $state('');
  let typeError = $state('');
  let memberSearch = $state('');
  let draggingId: string | null = $state(null);
  let orderedListEl: HTMLDivElement | undefined = $state();

  let isCreate = $derived(group === null);
  let groupTypeOptions = $derived(relationshipTypes.filter(rt => rt.target === null));
  let isOrdered = $derived(
    group
      ? group.relationshipType.ordered
      : relationshipTypes.find(rt => rt.id === selectedType)?.ordered === true
  );
  let wasOpen = $state(false);

  const collator = new Intl.Collator('zh-Hans-CN', { sensitivity: 'base' });
  let sortedPeople = $derived([...people].sort((a, b) => collator.compare(a.name, b.name)));
  let filteredPeople = $derived.by(() => {
    const needle = memberSearch.trim().toLowerCase();
    if (!needle) return sortedPeople;
    return sortedPeople.filter(p => p.name.toLowerCase().includes(needle));
  });
  let memberById = $derived(new Map(people.map(person => [person.id, person])));

  $effect(() => {
    if (open && !wasOpen) {
      if (group) {
        selectedMembers = group.members.map(member => member.id);
        selectedType = group.relationshipType.id;
      } else {
        selectedMembers = [...initialMemberIds];
        selectedType = '';
      }
      memberError = '';
      typeError = '';
      memberSearch = '';
      draggingId = null;
    }
    wasOpen = open;
  });

  function closeDialog() {
    open = false;
    selectedMembers = [];
    memberError = '';
    selectedType = '';
    typeError = '';
    memberSearch = '';
    draggingId = null;
  }

  async function saveGroup() {
    if (selectedMembers.length < 2) {
      memberError = '群组至少包含两名成员';
      return;
    }
    const memberMap = new Map(people.map(person => [person.id, person]));
    // Keep selectedMembers order (matters for ordered groups).
    const members = selectedMembers
      .map(id => memberMap.get(id))
      .filter((person): person is Person => person !== undefined);
    if (group) {
      const updatedGroup = new GroupNode(group.id, members, group.relationshipType);
      await updatedGroup.saveToIndexedDB();
      onGroupUpdated(updatedGroup);
    } else {
      const relationshipType = relationshipTypes.find(rt => rt.id === selectedType);
      if (!relationshipType) {
        typeError = '请选择关系类型';
        return;
      }
      const newGroup = GroupNode.create(members, relationshipType);
      await newGroup.saveToIndexedDB();
      onGroupUpdated(newGroup);
    }
    closeDialog();
  }

  function toggleMember(id: string) {
    if (selectedMembers.includes(id)) {
      selectedMembers = selectedMembers.filter(m => m !== id);
    } else {
      selectedMembers = [...selectedMembers, id];
    }
    if (selectedMembers.length >= 2) {
      memberError = '';
    }
  }

  function moveMember(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= selectedMembers.length) return;
    const next = [...selectedMembers];
    [next[index], next[target]] = [next[target], next[index]];
    selectedMembers = next;
  }

  function startMemberReorder(e: PointerEvent, id: string) {
    if (!orderedListEl) return;
    startPointerReorder({
      event: e,
      container: orderedListEl,
      itemSelector: '[data-order-id]',
      axis: 'vertical',
      draggedId: id,
      onStart: () => {
        draggingId = id;
      },
      onMove: (index) => {
        if (!selectedMembers.includes(id)) return;
        const others = selectedMembers.filter(memberId => memberId !== id);
        const clamped = Math.max(0, Math.min(index, others.length));
        const next = [...others];
        next.splice(clamped, 0, id);
        if (next.some((memberId, i) => memberId !== selectedMembers[i])) {
          selectedMembers = next;
        }
      },
      onEnd: () => {
        draggingId = null;
      },
    });
  }
</script>

<Modal isOpen={open} toggle={closeDialog}>
  <ModalHeader toggle={closeDialog}>
    {isCreate ? '创建群组' : '编辑群组'}
  </ModalHeader>
  <ModalBody>
    {#if isCreate}
      <FormGroup>
        <Label for="groupType">关系类型</Label>
        <select id="groupType" class="form-select" bind:value={selectedType}>
          <option value="">请选择</option>
          {#each groupTypeOptions as rt (rt.id)}
            <option value={rt.id}>{rt.name}{rt.ordered ? '（有序）' : ''}</option>
          {/each}
        </select>
        {#if groupTypeOptions.length === 0}
          <div class="form-text text-warning">暂无群组类型，请先在“关系类型”中添加只填单一名称的类型</div>
        {/if}
        {#if typeError}
          <div class="invalid-feedback d-block">{typeError}</div>
        {/if}
      </FormGroup>
    {/if}
    {#if isOrdered}
      <FormGroup>
        <Label>成员顺序</Label>
        <div bind:this={orderedListEl} class="ordered-list border rounded p-2 mb-1">
          {#each selectedMembers as id, index (id)}
            {@const member = memberById.get(id)}
            {#if member}
              <div
                class="ordered-item"
                class:dragging={draggingId === id}
                data-order-id={id}
              >
                <button
                  type="button"
                  class="drag-handle"
                  title="拖动调整顺序"
                  aria-label="拖动调整顺序"
                  onpointerdown={(e) => startMemberReorder(e, id)}
                >
                  <i class="bi bi-grip-vertical"></i>
                </button>
                <span class="order-index">{index + 1}</span>
                <span class="flex-grow-1 text-truncate">{member.name}</span>
                <button
                  type="button"
                  class="btn btn-light btn-sm"
                  disabled={index === 0}
                  title="上移"
                  aria-label="上移"
                  onclick={() => moveMember(index, -1)}
                >
                  <i class="bi bi-arrow-up"></i>
                </button>
                <button
                  type="button"
                  class="btn btn-light btn-sm"
                  disabled={index === selectedMembers.length - 1}
                  title="下移"
                  aria-label="下移"
                  onclick={() => moveMember(index, 1)}
                >
                  <i class="bi bi-arrow-down"></i>
                </button>
              </div>
            {/if}
          {/each}
          {#if selectedMembers.length === 0}
            <div class="text-muted small text-center py-2">请先选择成员</div>
          {/if}
        </div>
        <div class="form-text">拖动手柄或使用按钮调整顺序，顺序将按长幼/先后保存。</div>
      </FormGroup>
    {/if}
    <FormGroup>
      <Label>{isOrdered ? '选择成员（勾选后追加到顺序末尾）' : '包含成员'}</Label>
      <Input
        type="search"
        placeholder="搜索成员…"
        value={memberSearch}
        oninput={(e) => memberSearch = (e.target as HTMLInputElement).value}
        bsSize="sm"
        class="mb-2"
      />
      <div class="border rounded p-2" style="max-height: 300px; overflow-y: auto;">
        {#each filteredPeople as p (p.id)}
          <div class="form-check">
            <input
              class="form-check-input"
              type="checkbox"
              id={`member-${p.id}`}
              checked={selectedMembers.includes(p.id)}
              onchange={() => toggleMember(p.id)}
            />
            <label class="form-check-label" for={`member-${p.id}`}>
              {p.name}
            </label>
          </div>
        {/each}
      </div>
      {#if memberError}
        <div class="invalid-feedback d-block">{memberError}</div>
      {/if}
    </FormGroup>
  </ModalBody>
  <ModalFooter>
    <Button color="secondary" onclick={closeDialog}>取消</Button>
    <Button color="primary" onclick={saveGroup}>保存</Button>
  </ModalFooter>
</Modal>

<style>
  .ordered-list {
    max-height: 240px;
    overflow-y: auto;
  }

  .ordered-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 3px 4px;
    border-bottom: 1px solid rgba(0, 0, 0, 0.06);
  }

  .ordered-item:last-child {
    border-bottom: none;
  }

  .ordered-item.dragging {
    opacity: 0.5;
  }

  .drag-handle {
    cursor: grab;
    touch-action: none;
    padding: 2px 3px;
    color: #6c757d;
    user-select: none;
    border: none;
    background: none;
    line-height: 1;
  }

  .order-index {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: #0d6efd;
    color: #fff;
    font-size: 11px;
    flex: 0 0 auto;
  }
</style>

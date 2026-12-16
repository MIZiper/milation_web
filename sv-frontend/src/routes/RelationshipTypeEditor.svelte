<script lang="ts">
  import { RelationshipType } from '../models/PersonRelationship';
  import { Container, Row, Col, Input, Button, ListGroup, ListGroupItem } from '@sveltestrap/sveltestrap';
  import { onMount } from 'svelte';

  let sourceVal = $state('');
  let targetVal = $state('');
  let orderedVal = $state(false);
  let relationshipTypes: RelationshipType[] = $state([]);

  onMount(async () => {
    relationshipTypes = await RelationshipType.loadFromIndexedDB();
  });

  async function addRelationshipType() {
    if (sourceVal) {
      const newRelationshipType = RelationshipType.create(
        sourceVal,
        targetVal || null,
        orderedVal && !targetVal
      );
      relationshipTypes = [...relationshipTypes, newRelationshipType];
      await newRelationshipType.saveToIndexedDB();
      sourceVal = '';
      targetVal = '';
      orderedVal = false;
    }
  }

  async function toggleOrdered(rt: RelationshipType, checked: boolean) {
    const updated = new RelationshipType(rt.id, rt.source, rt.target, checked);
    await updated.saveToIndexedDB();
    relationshipTypes = relationshipTypes.map(type => type.id === updated.id ? updated : type);
  }

  async function deleteRelationshipType(idx: number) {
    const rt = relationshipTypes[idx];
    relationshipTypes = relationshipTypes.filter((_, i) => i !== idx);
    await RelationshipType.deleteFromIndexedDB(rt.id);
  }
</script>

<Container>
  <Row class="align-items-end mb-4">
    <Col>
      <label class="form-label" for="rtSource">关系类型</label>
      <Input id="rtSource" type="text" placeholder="关系类型" bind:value={sourceVal} />
    </Col>
    <Col md="4">
      <label class="form-label" for="rtTarget">（选填）关系类型</label>
      <Input id="rtTarget" type="text" placeholder="选填" bind:value={targetVal} />
    </Col>
    <Col xs="auto" class="d-flex align-items-center">
      <div class="form-check mb-0" title="成员按长幼/先后顺序排列">
        <input
          class="form-check-input"
          type="checkbox"
          id="rtOrdered"
          bind:checked={orderedVal}
          disabled={!!targetVal}
        />
        <label class="form-check-label text-nowrap" for="rtOrdered">有序群组</label>
      </div>
    </Col>
    <Col xs="auto">
      <Button color="primary" onclick={addRelationshipType}>
        <i class="bi bi-plus-lg"></i> 添加
      </Button>
    </Col>
  </Row>

  <ListGroup flush>
    {#each relationshipTypes as rt, idx (rt.id)}
      <ListGroupItem>
        <div class="d-flex justify-content-between align-items-center gap-2">
          <div class="d-flex align-items-center gap-2">
            <span>{rt.name}</span>
            {#if rt.ordered && rt.target === null}
              <span class="badge text-bg-primary">有序</span>
            {/if}
          </div>
          <div class="d-flex align-items-center gap-2">
            {#if rt.target === null}
              <div class="form-check form-switch mb-0" title="有序群组">
                <input
                  class="form-check-input"
                  type="checkbox"
                  role="switch"
                  checked={rt.ordered}
                  aria-label={`${rt.name} 有序群组`}
                  onchange={(e) => toggleOrdered(rt, (e.target as HTMLInputElement).checked)}
                />
              </div>
            {/if}
            <Button color="light" size="sm" onclick={() => deleteRelationshipType(idx)}>
              <i class="bi bi-trash"></i>
            </Button>
          </div>
        </div>
      </ListGroupItem>
    {/each}
    {#if relationshipTypes.length === 0}
      <ListGroupItem class="text-center text-muted py-5">
        暂无关系类型
      </ListGroupItem>
    {/if}
  </ListGroup>
</Container>

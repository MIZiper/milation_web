<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import * as d3 from 'd3';
  import { Person, RelationshipType, Relationship, GroupNode } from '../models/PersonRelationship';
  import { Container, Button, Modal, ModalHeader, ModalBody, Input } from '@sveltestrap/sveltestrap';
  import { navigate, route } from '../router';
  import { startPointerReorder } from '../utils/pointerReorder';

  type Entity = Person | GroupNode;

  let people: Person[] = $state([]);
  let relationshipTypes: RelationshipType[] = $state([]);
  let groups: GroupNode[] = $state([]);
  let relationships: Relationship[] = $state([]);

  let focus: Entity | null = $state(null);
  let history: Entity[] = $state([]);
  let pickerOpen = $state(false);
  let pickerSearch = $state('');
  let loaded = $state(false);
  let lastFocusParam: string | null = null;

  let graphEl: HTMLDivElement;
  let memberStripEl: HTMLDivElement | undefined = $state();
  let svgG: d3.Selection<SVGGElement, unknown, null, undefined> | null = null;
  let simulation: d3.Simulation<any, any> | null = null;
  let previousNodeIds = new Set<string>();
  let dragMoved = false;
  let draggingMemberId: string | null = $state(null);
  let reorderError = $state('');

  function asOrderedGroup(entity: Entity | null): GroupNode | null {
    return entity instanceof GroupNode && entity.relationshipType.ordered ? entity : null;
  }

  let focusedOrderedGroup = $derived(asOrderedGroup(focus));

  // Node positions live in a stable "world" coordinate space and are reused
  // across focus changes, so existing objects don't jump around.
  const positionCache = new Map<string, { x: number; y: number }>();
  let currentTransform: d3.ZoomTransform = d3.zoomIdentity;
  let framed = false;
  const zoomBehavior = d3.zoom<SVGSVGElement, unknown>()
    .scaleExtent([0.3, 3])
    .on('zoom', (event) => {
      currentTransform = event.transform;
      if (svgG) svgG.attr('transform', event.transform.toString());
    });

  const collator = new Intl.Collator('zh-Hans-CN', { sensitivity: 'base' });

  let pickerOptions = $derived(
    [...people, ...groups]
      .filter(e => e.name.toLowerCase().includes(pickerSearch.trim().toLowerCase()))
      .sort((a, b) => {
        const aGroup = a instanceof GroupNode ? 1 : 0;
        const bGroup = b instanceof GroupNode ? 1 : 0;
        if (aGroup !== bGroup) return aGroup - bGroup;
        return collator.compare(a.name, b.name);
      })
  );

  onMount(async () => {
    people = await Person.loadFromIndexedDB();
    relationshipTypes = await RelationshipType.loadFromIndexedDB();
    groups = await GroupNode.loadFromIndexedDBWith(people, relationshipTypes);
    relationships = await Relationship.loadFromIndexedDBWith(people, groups, relationshipTypes);
    loaded = true;
    if (typeof route.search.focus !== 'string') {
      pickerOpen = true;
    }
  });

  // Entering from the person list with ?focus=<id> starts the exploration there.
  $effect(() => {
    if (!loaded) return;
    const target = typeof route.search.focus === 'string' ? route.search.focus : '';
    if (target === (lastFocusParam ?? '')) return;
    lastFocusParam = target || null;
    if (!target) return;
    const entity = [...people, ...groups].find(e => e.id === target);
    if (entity) {
      untrack(() => {
        focus = entity;
        history = [];
        pickerOpen = false;
        drawEgo();
      });
    }
  });

  function setFocus(entity: Entity) {
    if (focus && focus.id === entity.id) {
      pickerOpen = false;
      return;
    }
    if (focus) history = [...history, focus];
    focus = entity;
    pickerOpen = false;
    reorderError = '';
    drawEgo();
  }

  function goBack() {
    if (history.length === 0) return;
    const stack = [...history];
    focus = stack.pop()!;
    history = stack;
    reorderError = '';
    drawEgo();
  }

  function openPicker() {
    pickerSearch = '';
    pickerOpen = true;
  }

  function buildEgo(f: Entity) {
    const entityById = new Map<string, Entity>();
    for (const person of people) entityById.set(person.id, person);
    for (const group of groups) entityById.set(group.id, group);

    const edges: any[] = [];
    const membershipsOfPerson = new Map<string, GroupNode[]>();
    for (const group of groups) {
      for (const member of group.members) {
        if (group.id === member.id) continue;
        edges.push({ a: group.id, b: member.id, kind: 'member' });
        const list = membershipsOfPerson.get(member.id);
        if (list) list.push(group);
        else membershipsOfPerson.set(member.id, [group]);
      }
    }

    const relationNeighbors = new Map<string, string[]>();
    const addRel = (from: string, to: string) => {
      const list = relationNeighbors.get(from);
      if (list) list.push(to);
      else relationNeighbors.set(from, [to]);
    };
    for (const rel of relationships) {
      if (rel.sourceEntity.id === rel.targetEntity.id) continue;
      edges.push({
        a: rel.sourceEntity.id,
        b: rel.targetEntity.id,
        kind: 'relationship',
        type: rel.relationshipType,
      });
      addRel(rel.sourceEntity.id, rel.targetEntity.id);
      addRel(rel.targetEntity.id, rel.sourceEntity.id);
    }

    const included = new Map<string, Entity>();
    const add = (id: string) => {
      const entity = entityById.get(id);
      if (entity && !included.has(id)) included.set(id, entity);
    };

    // Focus, plus its groups and the people sharing those groups.
    add(f.id);
    const focusGroups: GroupNode[] = [];
    if (f instanceof Person) {
      for (const group of membershipsOfPerson.get(f.id) ?? []) {
        focusGroups.push(group);
        add(group.id);
        for (const member of group.members) add(member.id);
      }
    } else {
      for (const member of f.members) add(member.id);
    }

    // Entities with a +/-1 relationship to the focus or to its groups
    // (for a group focus, also to its members).
    const relatedIds = new Set<string>();
    for (const id of relationNeighbors.get(f.id) ?? []) relatedIds.add(id);
    for (const group of focusGroups) {
      for (const id of relationNeighbors.get(group.id) ?? []) relatedIds.add(id);
    }
    if (f instanceof GroupNode) {
      for (const member of f.members) {
        for (const id of relationNeighbors.get(member.id) ?? []) relatedIds.add(id);
      }
    }

    for (const id of relatedIds) {
      const entity = entityById.get(id);
      if (!entity) continue;
      add(id);
      if (entity instanceof GroupNode) {
        for (const member of entity.members) add(member.id);
      }
    }

    const nodes = [...included.values()];
    const links = edges
      .filter(edge => included.has(edge.a) && included.has(edge.b))
      .map(edge => ({
        source: entityById.get(edge.a),
        target: entityById.get(edge.b),
        kind: edge.kind,
        type: edge.type,
      }));

    return { nodes, links };
  }

  type GroupRole = 'above' | 'below' | 'free';

  // Group members go above the group when it is the source of a directed
  // relationship, below when it is the target, and are left to the forces when
  // the group has both incoming and outgoing relationships.
  function computeGroupRoles(nodes: Entity[], links: any[]): Map<string, GroupRole> {
    const incoming = new Set<string>();
    const outgoing = new Set<string>();
    for (const link of links) {
      if (link.kind !== 'relationship') continue;
      const source = (link.source as Entity).id;
      const target = (link.target as Entity).id;
      outgoing.add(source);
      incoming.add(target);
    }
    const roles = new Map<string, GroupRole>();
    for (const node of nodes) {
      if (!(node instanceof GroupNode)) continue;
      const hasIncoming = incoming.has(node.id);
      const hasOutgoing = outgoing.has(node.id);
      roles.set(node.id, hasIncoming && hasOutgoing ? 'free' : hasOutgoing ? 'above' : 'below');
    }
    return roles;
  }

  function computeLayout(
    nodes: Entity[],
    links: any[],
    center: Entity,
    focusPos: { x: number; y: number },
  ): Map<string, { x: number; y: number }> {
    const nodeById = new Map(nodes.map(node => [node.id, node]));
    const levels = new Map<string, number>();
    for (const node of nodes) levels.set(node.id, 0);

    const relationEdges: { source: string; target: string }[] = [];
    const memberEdges: { group: string; member: string }[] = [];
    const adjacency = new Map<string, string[]>();
    const addAdjacency = (a: string, b: string) => {
      const list = adjacency.get(a);
      if (list) list.push(b);
      else adjacency.set(a, [b]);
    };
    for (const link of links) {
      const source = (link.source as Entity).id;
      const target = (link.target as Entity).id;
      if (!nodeById.has(source) || !nodeById.has(target)) continue;
      addAdjacency(source, target);
      addAdjacency(target, source);
      if (link.kind === 'member') memberEdges.push({ group: source, member: target });
      else relationEdges.push({ source, target });
    }

    const groupRoles = computeGroupRoles(nodes, links);
    const orderedGroups = nodes.filter(
      (node): node is GroupNode => node instanceof GroupNode && node.relationshipType.ordered,
    );

    // Directed relationships point downwards: source above target.
    // Ordered group members share a row.
    const maxLevel = 8;
    const passes = Math.max(4, nodes.length * 2);
    for (let pass = 0; pass < passes; pass++) {
      let changed = false;
      const raise = (id: string, desired: number) => {
        const current = levels.get(id);
        if (current === undefined) return;
        const next = Math.min(maxLevel, desired);
        if (next > current) {
          levels.set(id, next);
          changed = true;
        }
      };
      for (const edge of relationEdges) {
        raise(edge.target, (levels.get(edge.source) ?? 0) + 1);
      }
      for (const edge of memberEdges) {
        const role = groupRoles.get(edge.group) ?? 'below';
        if (role === 'above') {
          raise(edge.group, (levels.get(edge.member) ?? 0) + 1);
        } else if (role === 'below') {
          raise(edge.member, (levels.get(edge.group) ?? 0) + 1);
        }
      }
      for (const group of orderedGroups) {
        const role = groupRoles.get(group.id) ?? 'below';
        const memberIds = group.members.map(member => member.id).filter(id => nodeById.has(id));
        if (memberIds.length < 2) continue;
        let row: number;
        if (role === 'above') {
          row = Math.min(maxLevel, Math.max(...memberIds.map(id => levels.get(id) ?? 0)));
          for (const id of memberIds) {
            if ((levels.get(id) ?? 0) !== row) {
              levels.set(id, row);
              changed = true;
            }
          }
          const desiredGroup = Math.min(maxLevel, row + 1);
          if ((levels.get(group.id) ?? 0) < desiredGroup) {
            levels.set(group.id, desiredGroup);
            changed = true;
          }
        } else if (role === 'free') {
          row = Math.min(maxLevel, Math.max(...memberIds.map(id => levels.get(id) ?? 0)));
          for (const id of memberIds) {
            if ((levels.get(id) ?? 0) !== row) {
              levels.set(id, row);
              changed = true;
            }
          }
        } else {
          row = Math.min(
            maxLevel,
            Math.max(
              (levels.get(group.id) ?? 0) + 1,
              ...memberIds.map(id => levels.get(id) ?? 0),
            ),
          );
          for (const id of memberIds) {
            if ((levels.get(id) ?? 0) !== row) {
              levels.set(id, row);
              changed = true;
            }
          }
        }
      }
      if (!changed) break;
    }

    const centerLevel = levels.get(center.id) ?? 0;
    const layers = new Map<number, Entity[]>();
    for (const node of nodes) {
      const level = (levels.get(node.id) ?? 0) - centerLevel;
      const list = layers.get(level);
      if (list) list.push(node);
      else layers.set(level, [node]);
    }
    for (const list of layers.values()) {
      list.sort((a, b) => collator.compare(a.name, b.name) || a.id.localeCompare(b.id));
    }

    const enforceOrdered = (list: Entity[]): Entity[] => {
      let result = [...list];
      for (const group of orderedGroups) {
        const order = group.members.map(member => member.id);
        const present = result.filter(entity => order.includes(entity.id));
        if (present.length < 2) continue;
        const insertAt = Math.min(...present.map(entity => result.indexOf(entity)));
        const ordered = [...present].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
        const remaining = result.filter(entity => !present.includes(entity));
        remaining.splice(Math.max(0, Math.min(insertAt, remaining.length)), 0, ...ordered);
        result = remaining;
      }
      return result;
    };

    // A few barycenter passes keep the layered layout orderly and reduce crossings.
    for (let iteration = 0; iteration < 4; iteration++) {
      const ranks = new Map<string, number>();
      for (const list of layers.values()) {
        const middle = (list.length - 1) / 2;
        list.forEach((node, index) => ranks.set(node.id, index - middle));
      }
      const barycenter = (node: Entity): number => {
        const neighbours = adjacency.get(node.id) ?? [];
        let sum = 0;
        let count = 0;
        for (const id of neighbours) {
          const rank = ranks.get(id);
          if (rank === undefined) continue;
          sum += rank;
          count++;
        }
        return count > 0 ? sum / count : 0;
      };
      for (const [level, list] of layers) {
        const sorted = [...list].sort((a, b) => {
          const diff = barycenter(a) - barycenter(b);
          if (diff !== 0) return diff;
          return collator.compare(a.name, b.name) || a.id.localeCompare(b.id);
        });
        layers.set(level, enforceOrdered(sorted));
      }
    }

    const xSpacing = 140;
    const ySpacing = 130;
    const positions = new Map<string, { x: number; y: number }>();
    for (const [level, list] of layers) {
      const count = list.length;
      list.forEach((node, index) => {
        positions.set(node.id, {
          x: (index - (count - 1) / 2) * xSpacing,
          y: level * ySpacing,
        });
      });
    }

    const centerPosition = positions.get(center.id) ?? { x: 0, y: 0 };
    for (const [id, position] of positions) {
      positions.set(id, {
        x: position.x - centerPosition.x + focusPos.x,
        y: position.y - centerPosition.y + focusPos.y,
      });
    }
    return positions;
  }

  function drawEgo() {
    const center = focus;
    if (!graphEl || !center) return;

    simulation?.stop();
    d3.select(graphEl).selectAll('svg').remove();

    const width = graphEl.clientWidth || 800;
    const height = graphEl.clientHeight || 600;

    const { nodes, links } = buildEgo(center);

    // Guide positions express vertical direction and ordered-group rows;
    // forces still decide the final positions based on attraction.
    const focusPos = positionCache.get(center.id) ?? { x: 0, y: 0 };
    const guidePositions = computeLayout(nodes, links, center, focusPos);

    const previousIds = new Set(previousNodeIds);
    const starts = new Map<string, { x: number; y: number }>();
    for (const node of nodes as any[]) {
      node.vx = 0;
      node.vy = 0;
      node.fx = null;
      node.fy = null;
      if (node.id === center.id) {
        starts.set(node.id, { x: focusPos.x, y: focusPos.y });
      } else if (previousIds.has(node.id) && positionCache.has(node.id)) {
        starts.set(node.id, positionCache.get(node.id)!);
      }
    }

    const adjacency = new Map<string, string[]>();
    const addAdjacency = (a: string, b: string) => {
      const list = adjacency.get(a);
      if (list) list.push(b);
      else adjacency.set(a, [b]);
    };
    for (const link of links) {
      const source = (link.source as Entity).id;
      const target = (link.target as Entity).id;
      addAdjacency(source, target);
      addAdjacency(target, source);
    }

    // New nodes are seeded from the current positions of the entities they
    // connect to, then the simulation recalculates a natural position for them.
    let newCount = 0;
    const newOrder = new Map<string, number>();
    for (const node of nodes as any[]) {
      if (starts.has(node.id)) continue;
      const neighbours = adjacency.get(node.id) ?? [];
      let sx = 0;
      let sy = 0;
      let count = 0;
      for (const id of neighbours) {
        const start = starts.get(id);
        if (!start) continue;
        sx += start.x;
        sy += start.y;
        count++;
      }
      const guide = guidePositions.get(node.id) ?? focusPos;
      const angle = newCount * 2.39996;
      const spread = 24 + (newCount % 4) * 12;
      const seed = count > 0
        ? { x: sx / count + Math.cos(angle) * 18, y: sy / count + Math.sin(angle) * 18 }
        : { x: guide.x + Math.cos(angle) * spread, y: guide.y + Math.sin(angle) * spread };
      starts.set(node.id, seed);
      newOrder.set(node.id, newCount++);
    }

    const startNow = performance.now();
    for (const node of nodes as any[]) {
      const start = starts.get(node.id) ?? guidePositions.get(node.id) ?? focusPos;
      const isNew = !previousIds.has(node.id);
      const order = newOrder.get(node.id);
      const delay = isNew
        ? (node.id === center.id ? 0 : 60 + Math.min((order ?? 0) * 70, 520))
        : 0;
      node.x = start.x;
      node.y = start.y;
      node.__revealAt = isNew ? startNow + delay : undefined;
    }
    previousNodeIds = new Set(nodes.map(node => node.id));

    const svg = d3.select(graphEl)
      .append('svg')
      .attr('width', width)
      .attr('height', height);

    const g = svg.append('g');
    svgG = g;

    const linkColor = '#999';
    const memberColor = '#bbb';

    g.append('defs').append('marker')
      .attr('id', 'ego-arrow')
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 26)
      .attr('refY', 0)
      .attr('markerWidth', 6)
      .attr('markerHeight', 6)
      .attr('orient', 'auto')
      .append('path')
      .attr('d', 'M0,-5L10,0L0,5')
      .attr('fill', linkColor);

    const link = g.append('g')
      .attr('class', 'links')
      .selectAll('line')
      .data(links)
      .enter().append('line')
      .attr('stroke-width', 1.5)
      .attr('stroke', (d: any) => d.kind === 'member' ? memberColor : linkColor)
      .attr('stroke-dasharray', (d: any) => d.kind === 'member' ? '4 2' : null)
      .attr('marker-end', (d: any) => d.kind === 'member' ? null : 'url(#ego-arrow)');

    const relationshipLinks = links.filter((l: any) => l.kind === 'relationship');
    g.append('g')
      .attr('class', 'link-labels')
      .selectAll('text')
      .data(relationshipLinks)
      .enter().append('text')
      .attr('dx', 8)
      .attr('dy', -6)
      .style('font-size', '10px')
      .style('fill', linkColor)
      .text((d: any) => d.type.name);

    const node = g.append('g')
      .attr('class', 'nodes')
      .selectAll('g')
      .data(nodes)
      .enter().append('g')
      .style('cursor', 'pointer')
      .on('click', (_event: any, d: any) => {
        if (dragMoved) return;
        setFocus(d);
      })
      .call(d3.drag<SVGGElement, any>()
        .filter((d: any) => d.id !== center.id)
        .on('start', dragstarted)
        .on('drag', dragged)
        .on('end', dragended) as any);

    const personNodes = node.filter((d: any) => d instanceof Person);

    personNodes.append('circle')
      .attr('r', 21)
      .attr('fill', '#fff')
      .attr('stroke', (d: any) => d.id === center.id ? '#0d6efd' : '#dee2e6')
      .attr('stroke-width', (d: any) => d.id === center.id ? 3 : 1);

    personNodes.append('image')
      .attr('href', (d: any) => d.thumbnailPhoto || './whobody.png')
      .attr('x', -20)
      .attr('y', -20)
      .attr('width', 40)
      .attr('height', 40)
      .style('clip-path', 'circle(50%)');

    personNodes.append('text')
      .attr('dx', 27)
      .attr('dy', 5)
      .style('font-size', '15px')
      .style('paint-order', 'stroke')
      .style('stroke', '#fff')
      .style('stroke-width', '3px')
      .style('stroke-linejoin', 'round')
      .text((d: any) => d.name);

    const groupNodes = node.filter((d: any) => d instanceof GroupNode);
    const groupText = groupNodes.append('text')
      .attr('dy', 5)
      .style('font-size', '10px')
      .style('text-anchor', 'middle')
      .text((d: any) => d.relationshipType.name);

    groupText.each(function (this: SVGTextElement) {
      const bbox = this.getBBox();
      const parent = this.parentNode as Element | null;
      if (!parent) return;
      const isFocus = (d3.select(this).datum() as any).id === center.id;
      d3.select(parent).insert('rect', 'text')
        .attr('x', bbox.x - 6)
        .attr('y', bbox.y - 4)
        .attr('width', bbox.width + 12)
        .attr('height', bbox.height + 8)
        .attr('rx', 6)
        .attr('fill', 'white')
        .attr('stroke', isFocus ? '#0d6efd' : '#dee2e6')
        .attr('stroke-width', isFocus ? 2 : 1);
    });

    // Keep the previous camera transform, then smoothly pan so the new focus is centered.
    const k = currentTransform.k;
    const target = d3.zoomIdentity
      .translate(width / 2 - k * focusPos.x, height / 2 - k * focusPos.y)
      .scale(k);
    svg.call(zoomBehavior);
    if (framed) {
      svg.call(zoomBehavior.transform, currentTransform);
      svg.transition().duration(500).ease(d3.easeCubicOut).call(zoomBehavior.transform as any, target);
    } else {
      currentTransform = target;
      svg.call(zoomBehavior.transform, target);
      framed = true;
    }

    const orderedMemberIds = new Set<string>();
    const sourceAboveMemberIds = new Set<string>();
    const groupRoles = computeGroupRoles(nodes, links);
    for (const node of nodes) {
      if (!(node instanceof GroupNode)) continue;
      if (node.relationshipType.ordered) {
        for (const member of node.members) orderedMemberIds.add(member.id);
      }
      // Members above an arrow-source group should stay near the group
      // instead of being pushed too far away by a strong vertical force.
      if (groupRoles.get(node.id) === 'above') {
        for (const member of node.members) sourceAboveMemberIds.add(member.id);
      }
    }
    const focusOrderedMemberIds = new Set<string>();
    if (center instanceof GroupNode && center.relationshipType.ordered) {
      for (const member of center.members) focusOrderedMemberIds.add(member.id);
    }

    // Pin the focus node so the camera stays centered on it; all other nodes
    // are free to settle under attraction and repulsion.
    (center as any).fx = focusPos.x;
    (center as any).fy = focusPos.y;

    ticked();

    simulation = d3.forceSimulation(nodes as any)
      .force('link', d3.forceLink(links as any).id((d: any) => d.id)
        .distance((d: any) => d.kind === 'member' ? 90 : 150)
        .strength((d: any) => d.kind === 'member' ? 0.7 : 0.6))
      .force('charge', d3.forceManyBody().strength(-360).distanceMax(900))
      .force('collide', d3.forceCollide()
        .radius((d: any) => d instanceof Person ? 32 : 46)
        .strength(0.9))
      .force('x', d3.forceX((d: any) =>
        focusOrderedMemberIds.has(d.id) || orderedMemberIds.has(d.id)
          ? (guidePositions.get(d.id)?.x ?? focusPos.x)
          : focusPos.x)
        .strength((d: any) =>
          focusOrderedMemberIds.has(d.id) ? 0.5 : orderedMemberIds.has(d.id) ? 0.25 : 0.04))
      .force('y', d3.forceY((d: any) => guidePositions.get(d.id)?.y ?? focusPos.y)
        .strength((d: any) =>
          sourceAboveMemberIds.has(d.id)
            ? 0.01
            : focusOrderedMemberIds.has(d.id)
              ? 0.55
              : orderedMemberIds.has(d.id)
                ? 0.3
                : 0.2))
      .alpha(0.9)
      .alphaDecay(0.035)
      .velocityDecay(0.35);

    simulation.on('tick', ticked);
    simulation.on('end', ticked);
  }

  function ticked() {
    if (!svgG) return;
    const now = performance.now();
    const opacityOf = (node: any): number => {
      if (typeof node.__revealAt !== 'number') return 1;
      const elapsed = now - node.__revealAt;
      if (elapsed <= 0) return 0;
      return Math.min(1, elapsed / 180);
    };

    svgG.selectAll<SVGLineElement, any>('.links line')
      .attr('x1', (d: any) => d.source.x)
      .attr('y1', (d: any) => d.source.y)
      .attr('x2', (d: any) => d.target.x)
      .attr('y2', (d: any) => d.target.y)
      .attr('opacity', (d: any) => Math.min(opacityOf(d.source), opacityOf(d.target)));

    svgG.selectAll<SVGTextElement, any>('.link-labels text')
      .attr('x', (d: any) => (d.source.x + d.target.x) / 2)
      .attr('y', (d: any) => (d.source.y + d.target.y) / 2)
      .attr('opacity', (d: any) => Math.min(opacityOf(d.source), opacityOf(d.target)));

    svgG.selectAll<SVGGElement, any>('.nodes g')
      .attr('transform', (d: any) => `translate(${d.x},${d.y})`)
      .attr('opacity', (d: any) => opacityOf(d))
      .attr('pointer-events', (d: any) => opacityOf(d) > 0.05 ? 'all' : 'none')
      .each((d: any) => {
        positionCache.set(d.id, { x: d.x, y: d.y });
      });
  }

  function dragstarted(event: d3.D3DragEvent<SVGGElement, any, any>, d: any) {
    dragMoved = false;
    d.__revealAt = undefined;
    if (!event.active) simulation?.alphaTarget(0.25).restart();
    d.fx = d.x;
    d.fy = d.y;
  }

  function dragged(event: d3.D3DragEvent<SVGGElement, any, any>, d: any) {
    if (event.dx !== 0 || event.dy !== 0) dragMoved = true;
    d.fx = event.x;
    d.fy = event.y;
  }

  function dragended(event: d3.D3DragEvent<SVGGElement, any, any>, d: any) {
    if (!event.active) simulation?.alphaTarget(0);
    d.fx = null;
    d.fy = null;
  }

  function reorderFocusMembers(draggedId: string, index: number): boolean {
    if (!(focus instanceof GroupNode) || !focus.relationshipType.ordered) return false;
    const current = focus.members;
    const dragged = current.find(member => member.id === draggedId);
    if (!dragged) return false;
    const others = current.filter(member => member.id !== draggedId);
    const clamped = Math.max(0, Math.min(index, others.length));
    const nextMembers = [...others];
    nextMembers.splice(clamped, 0, dragged);
    if (nextMembers.every((member, i) => member.id === current[i].id)) return false;

    const updated = new GroupNode(focus.id, nextMembers, focus.relationshipType);
    groups = groups.map(group => group.id === updated.id ? updated : group);
    history = history.map(entity => entity instanceof GroupNode && entity.id === updated.id ? updated : entity);
    focus = updated;
    return true;
  }

  function startMemberReorder(e: PointerEvent, id: string) {
    if (!focusedOrderedGroup || !memberStripEl) return;
    let changed = false;
    startPointerReorder({
      event: e,
      container: memberStripEl,
      itemSelector: '[data-order-id]',
      axis: 'horizontal',
      draggedId: id,
      onStart: () => {
        draggingMemberId = id;
        reorderError = '';
      },
      onMove: (index) => {
        if (reorderFocusMembers(id, index)) changed = true;
      },
      onEnd: () => {
        draggingMemberId = null;
        if (changed) void saveFocusedOrder();
      },
    });
  }

  async function saveFocusedOrder() {
    if (!(focus instanceof GroupNode)) return;
    const group = focus;
    drawEgo();
    try {
      await group.saveToIndexedDB();
      reorderError = '';
    } catch (err) {
      reorderError = err instanceof Error ? err.message : '保存顺序失败';
    }
  }

  function pickerItemLabel(entity: Entity): string {
    return entity instanceof GroupNode ? `${entity.name} (群组)` : entity.name;
  }
</script>

<Container fluid>
  <div class="explore-header">
    {#if history.length > 0}
      <Button color="light" size="sm" onclick={goBack} title="返回上一个焦点" aria-label="返回">
        <i class="bi bi-arrow-left"></i>
      </Button>
    {/if}
    <div class="focus-title">
      {#if focus}
        <div class="focus-title-inner">
          <span class="fw-bold focus-name">{focus.name}</span>
          {#if focus instanceof GroupNode}
            <span class="badge text-bg-secondary">群组</span>
          {/if}
          {#if focus instanceof Person}
            <button
              type="button"
              class="focus-edit-btn"
              title="返回人员列表编辑该人员"
              aria-label={`编辑 ${focus.name}`}
              onclick={() => navigate('/person-list', { search: { edit: (focus as Person).id } })}
            >
              <i class="bi bi-pencil"></i>
            </button>
            <button
              type="button"
              class="focus-edit-btn"
              title="返回人员列表编辑该人员的关系"
              aria-label={`编辑 ${focus.name} 的关系`}
              onclick={() => navigate('/person-list', { search: { relations: (focus as Person).id } })}
            >
              <i class="bi bi-diagram-3"></i>
            </button>
          {/if}
        </div>
      {:else}
        <span class="text-muted">关系探索</span>
      {/if}
    </div>
    <Button color="outline-secondary" size="sm" class="text-nowrap" title="查看全员关系图" onclick={() => navigate('/relationship-graph')}>
      <i class="bi bi-diagram-3"></i> 全员关系
    </Button>
    <Button color="secondary" size="sm" onclick={openPicker} title="选择关注对象">
      <i class="bi bi-search"></i>
    </Button>
  </div>

  <div class="graph-wrapper">
    <div bind:this={graphEl} class="graph"></div>
    {#if !focus}
      <div class="placeholder">
        <i class="bi bi-diagram-2" style="font-size: 3rem;"></i>
        <p class="mt-3 text-muted">选择一个人员或群组开始探索</p>
        <Button color="primary" onclick={openPicker}>选择关注对象</Button>
      </div>
    {/if}
  </div>

  {#if focusedOrderedGroup}
    <div class="ordered-strip-wrap">
      <div class="d-flex justify-content-between align-items-center mb-1">
        <small class="text-muted">成员顺序（拖动调整）</small>
        {#if reorderError}
          <small class="text-danger">{reorderError}</small>
        {/if}
      </div>
      <div class="ordered-strip" bind:this={memberStripEl}>
        {#each focusedOrderedGroup.members as member, index (member.id)}
          <div
            class="ordered-member"
            class:dragging={draggingMemberId === member.id}
            data-order-id={member.id}
          >
            <button
              type="button"
              class="drag-handle"
              title="拖动调整顺序"
              aria-label="拖动调整顺序"
              onpointerdown={(e) => startMemberReorder(e, member.id)}
            >
              <i class="bi bi-grip-vertical"></i>
            </button>
            <span class="member-index">{index + 1}</span>
            <img
              src={member.thumbnailPhoto || './whobody.png'}
              alt={member.name}
              width="24"
              height="24"
              class="rounded-circle"
              style="object-fit: cover;"
            />
            <span class="member-name">{member.name}</span>
          </div>
        {/each}
      </div>
    </div>
  {/if}

  <div class="legend">
    <span><span class="legend-line solid"></span> 直接关系</span>
    <span><span class="legend-line dashed"></span> 群组成员</span>
    <span class="text-muted">点击节点切换焦点</span>
  </div>

  <Modal isOpen={pickerOpen} toggle={() => pickerOpen = false}>
    <ModalHeader toggle={() => pickerOpen = false}>选择关注对象</ModalHeader>
    <ModalBody>
      <Input
        type="search"
        placeholder="搜索姓名…"
        value={pickerSearch}
        oninput={(e) => pickerSearch = (e.target as HTMLInputElement).value}
      />
      <div class="picker-list">
        {#each pickerOptions as option (option.id)}
          <button class="picker-item" onclick={() => setFocus(option)}>
            {#if option instanceof Person}
              <img
                src={option.thumbnailPhoto || './whobody.png'}
                alt={option.name}
                width="36"
                height="36"
                class="rounded-circle me-2"
                style="object-fit: cover;"
              />
            {:else}
              <i class="bi bi-people me-2"></i>
            {/if}
            <span>{pickerItemLabel(option)}</span>
          </button>
        {/each}
        {#if pickerOptions.length === 0}
          <div class="text-center text-muted py-3">未找到匹配对象</div>
        {/if}
      </div>
    </ModalBody>
  </Modal>
</Container>

<style>
  .explore-header {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
    min-height: 32px;
  }

  .focus-title {
    flex: 1;
    min-width: 0;
  }

  .focus-title-inner {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .focus-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .focus-edit-btn {
    flex: none;
    background: none;
    border: none;
    padding: 2px 4px;
    color: #6c757d;
    cursor: pointer;
    line-height: 1;
  }

  .focus-edit-btn:hover {
    color: #0d6efd;
  }

  .graph-wrapper {
    position: relative;
  }

  .graph {
    border: 1px solid #ccc;
    border-radius: 4px;
    overflow: hidden;
    width: 100%;
    height: 80vh;
    min-height: 460px;
    background: #fff;
  }

  .placeholder {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    color: #6c757d;
  }

  .ordered-strip-wrap {
    margin-top: 8px;
  }

  .ordered-strip {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    padding: 6px;
    border: 1px solid #dee2e6;
    border-radius: 6px;
    background: #f8f9fa;
  }

  .ordered-member {
    display: flex;
    align-items: center;
    gap: 5px;
    flex: 0 0 auto;
    padding: 4px 8px 4px 4px;
    border: 1px solid #dee2e6;
    border-radius: 6px;
    background: #fff;
    user-select: none;
  }

  .ordered-member.dragging {
    opacity: 0.5;
    border-color: #0d6efd;
  }

  .drag-handle {
    cursor: grab;
    touch-action: none;
    padding: 4px 2px;
    color: #6c757d;
    user-select: none;
    border: none;
    background: none;
    line-height: 1;
  }

  .member-index {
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

  .member-name {
    font-size: 13px;
    white-space: nowrap;
  }

  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    margin-top: 8px;
    font-size: 12px;
    color: #495057;
  }

  .legend-line {
    display: inline-block;
    width: 24px;
    height: 0;
    vertical-align: middle;
    border-top: 2px solid #999;
    margin-right: 4px;
  }

  .legend-line.dashed {
    border-top: 2px dashed #bbb;
  }

  .picker-list {
    margin-top: 12px;
    max-height: 50vh;
    overflow-y: auto;
  }

  .picker-item {
    display: flex;
    align-items: center;
    width: 100%;
    padding: 8px 4px;
    border: none;
    border-bottom: 1px solid rgba(0, 0, 0, 0.08);
    background: none;
    text-align: left;
    cursor: pointer;
  }

  .picker-item:hover {
    background: rgba(13, 110, 253, 0.06);
  }
</style>

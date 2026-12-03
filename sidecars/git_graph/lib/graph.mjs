export function parseRefs(refs) {
  return (refs || '').split(', ').filter(Boolean).map((ref) => {
    const current = ref.startsWith('HEAD -> ');
    if (ref === 'HEAD' || current) {
      const target = ref.slice('HEAD -> '.length).replace(/^refs\/heads\//, '');
      return { type: 'head', name: current ? 'HEAD -> ' + target : 'HEAD', isCurrent: true };
    }
    if (ref.startsWith('tag: ')) {
      return { type: 'tag', name: ref.slice(5).replace(/^refs\/tags\//, ''), isCurrent: false };
    }
    if (ref.startsWith('refs/tags/')) {
      return { type: 'tag', name: ref.slice('refs/tags/'.length), isCurrent: false };
    }
    if (ref.startsWith('refs/remotes/') || /^(origin|upstream)\//.test(ref)) {
      return { type: 'remote', name: ref.replace(/^refs\/remotes\//, ''), isCurrent: false };
    }
    return { type: 'local', name: ref.replace(/^refs\/heads\//, ''), isCurrent: false };
  });
}

export function buildGraphLayout(commits, headHash) {
  const activeLanes = [];
  const laneColors = [];
  let nextColor = 0;
  let maxLanes = 0;

  function allocate(hash) {
    const free = activeLanes.indexOf(null);
    const lane = free === -1 ? activeLanes.length : free;
    activeLanes[lane] = hash;
    laneColors[lane] = nextColor++ % 8;
    maxLanes = Math.max(maxLanes, lane + 1);
    return lane;
  }

  const enrichedCommits = commits.map((commit) => {
    const incoming = activeLanes.flatMap((hash, lane) => hash === commit.hash ? [lane] : []);
    const lane = incoming[0] ?? allocate(commit.hash);
    const colorIndex = laneColors[lane];
    const mergeInEdges = incoming.slice(1).map((fromLane) => {
      activeLanes[fromLane] = null;
      return { fromLane, toLane: lane, colorIndex: laneColors[fromLane] };
    });
    const passThroughLanes = activeLanes.flatMap((hash, index) => {
      return hash !== null && index !== lane ? [{ lane: index, colorIndex: laneColors[index] }] : [];
    });

    const outLanes = [];
    const branchOutEdges = [];
    const firstParent = commit.parents[0];
    const existingParentLane = firstParent ? activeLanes.indexOf(firstParent) : -1;
    if (firstParent && existingParentLane === -1) {
      activeLanes[lane] = firstParent;
      outLanes.push(lane);
    } else {
      activeLanes[lane] = null;
      if (firstParent) {
        outLanes.push(existingParentLane);
        branchOutEdges.push({ fromLane: lane, toLane: existingParentLane, colorIndex });
      }
    }

    for (const parent of commit.parents.slice(1)) {
      const existing = activeLanes.indexOf(parent);
      const target = existing === -1 ? allocate(parent) : existing;
      if (outLanes.includes(target)) continue;
      outLanes.push(target);
      branchOutEdges.push({ fromLane: lane, toLane: target, colorIndex: laneColors[target] });
    }

    return {
      ...commit,
      lane, colorIndex,
      isHead: commit.hash === headHash,
      isMerge: commit.parents.length > 1,
      parsedRefs: parseRefs(commit.refs),
      // Lanes index x coordinates. Incoming edges end at the node; outgoing edges start there.
      graphRow: { lane, colorIndex, inLanes: incoming, outLanes, mergeInEdges, branchOutEdges, passThroughLanes },
    };
  });

  return { commits: enrichedCommits, maxLanes };
}

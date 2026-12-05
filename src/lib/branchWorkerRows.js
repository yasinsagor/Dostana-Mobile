function buildBranchWorkerRows(branch, names) {
  const distinct = new Set(names.filter(name => typeof name === 'string').map(name => name.trim()).filter(Boolean));
  return [...distinct].map(name => ({ branch, name, active: true }));
}

module.exports = { buildBranchWorkerRows };

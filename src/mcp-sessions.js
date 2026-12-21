export class McpSessions {
  #sessions = new Map();
  #onChange;

  constructor(onChange) {
    this.#onChange = onChange;
  }

  get all() { return [...this.#sessions.values()]; }

  sync(entries) {
    this.#sessions = new Map(entries.map(info => {
      const session = this.#sessions.get(info.id) ?? {
        project: null, requiresClaim: false, clipboard: { selection: null },
      };
      Object.assign(session, info);
      return [info.id, session];
    }));
    this.#onChange();
  }

  get(id) {
    const session = this.#sessions.get(id);
    if (!session) throw new Error('This MCP session has disconnected. Reconnect before editing.');
    return session;
  }

  owner(project) {
    return this.all.find(session => session.project === project || session.project?.sources?.includes(project));
  }

  checkAvailable(session, project) {
    if (this.get(session.id) !== session) throw new Error('This MCP session has disconnected.');
    for (const target of [project, ...(project.sources ?? [])]) {
      const owner = this.owner(target);
      if (owner && owner !== session) {
        throw new Error(`Project is controlled by MCP session ${owner.name} (${owner.id.slice(0, 8)}). Choose another project or wait for its release.`);
      }
    }
  }

  claim(session, project) {
    this.checkAvailable(session, project);
    if (session.project === project) return;
    session.project = project;
    session.requiresClaim = false;
    this.#onChange();
  }

  release(session) {
    if (!session?.project) return false;
    session.project = null;
    session.requiresClaim = true;
    this.#onChange();
    return true;
  }

  releaseAll() {
    for (const session of this.all) this.release(session);
  }
}

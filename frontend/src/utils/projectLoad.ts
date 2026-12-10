import type { BoardInstance, BoardKind } from '../types/board';

export interface RawProject {
  board_type: string;
  files: { name: string; content: string }[];
  file_groups?: { groupId: string; files: { name: string; content: string }[] }[];
  boards_json?: string;
  libraries_json?: string;
  code: string;
  components_json: string;
  wires_json: string;
}

/** Build a loadProjectState payload from a server ProjectResponse. Falls back
 *  to a single default board when the project predates multi-board persistence. */
export function buildLoadPayload(project: RawProject) {
  let boards: BoardInstance[] = [];
  let explicitBoardsList = false;
  try {
    const parsed = JSON.parse(project.boards_json || 'null');
    if (Array.isArray(parsed)) explicitBoardsList = true;
    if (Array.isArray(parsed) && parsed.length > 0) {
      boards = parsed.map((b: Partial<BoardInstance> & { id: string; boardKind: string }) => ({
        id: b.id,
        name: b.name,
        boardKind: b.boardKind as BoardKind,
        x: b.x ?? 50,
        y: b.y ?? 50,
        rotation: b.rotation,
        scale: b.scale,
        seatedOn: b.seatedOn,
        running: false,
        compiledProgram: b.compiledProgram ?? null,
        serialOutput: '',
        serialBaudRate: b.serialBaudRate ?? 0,
        serialMonitorOpen: false,
        activeFileGroupId: b.activeFileGroupId ?? `group-${b.id}`,
        languageMode: b.languageMode ?? 'arduino',
        boardOptions: b.boardOptions,
        spiffsFiles: b.spiffsFiles,
        sdFiles: b.sdFiles,
        libraries: b.libraries,
      }));
    }
  } catch {
    // ignore
  }
  if (boards.length === 0 && !explicitBoardsList) {
    const kind = (project.board_type || 'arduino-uno') as BoardKind;
    boards = [
      {
        id: kind,
        boardKind: kind,
        x: 50,
        y: 50,
        running: false,
        compiledProgram: null,
        serialOutput: '',
        serialBaudRate: 0,
        serialMonitorOpen: false,
        activeFileGroupId: `group-${kind}`,
        languageMode: 'arduino',
      },
    ];
  }

  if (!boards.some((b) => b.libraries && b.libraries.length)) {
    try {
      const union = JSON.parse(project.libraries_json || '[]');
      if (Array.isArray(union) && union.length) {
        for (const b of boards) b.libraries = union as string[];
      }
    } catch {
      // ignore
    }
  }

  const fileGroups: Record<string, { name: string; content: string }[]> = {};
  if (project.file_groups && project.file_groups.length > 0) {
    for (const g of project.file_groups) {
      fileGroups[g.groupId] = g.files.map((f) => ({ name: f.name, content: f.content }));
    }
  }
  for (const b of boards) {
    if (!fileGroups[b.activeFileGroupId] || fileGroups[b.activeFileGroupId].length === 0) {
      const fallback =
        project.files && project.files.length > 0
          ? project.files
          : project.code
            ? [{ name: 'sketch.ino', content: project.code }]
            : [{ name: 'sketch.ino', content: '' }];
      fileGroups[b.activeFileGroupId] = fallback.map((f) => ({
        name: f.name,
        content: f.content,
      }));
    }
  }

  let components: unknown[] = [];
  let wires: unknown[] = [];
  try {
    components = JSON.parse(project.components_json || '[]');
  } catch {
    components = [];
  }
  try {
    wires = JSON.parse(project.wires_json || '[]');
  } catch {
    wires = [];
  }

  return {
    boards,
    fileGroups,
    components: components as never[],
    wires: wires as never[],
    activeBoardId: boards[0]?.id ?? null,
  };
}

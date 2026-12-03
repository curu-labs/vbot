import {
  FILE_EDIT_TOOL_NAME,
  FILE_READ_TOOL_NAME,
  FILE_WRITE_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  NOTEBOOK_EDIT_TOOL_NAME,
} from './names.js';

export const READ_SEARCH_TOOL_NAMES: readonly string[] = [
  FILE_READ_TOOL_NAME,
  GREP_TOOL_NAME,
  GLOB_TOOL_NAME,
];

export const READ_SEARCH_TOOL_NAME_SET: ReadonlySet<string> = new Set(
  READ_SEARCH_TOOL_NAMES,
);

export function isReadSearchToolName(toolName: string): boolean {
  return READ_SEARCH_TOOL_NAME_SET.has(toolName);
}

export const FILE_MUTATION_TOOL_NAMES: readonly string[] = [
  FILE_EDIT_TOOL_NAME,
  FILE_WRITE_TOOL_NAME,
];

export const FILE_MUTATION_TOOL_NAME_SET: ReadonlySet<string> = new Set(
  FILE_MUTATION_TOOL_NAMES,
);

export function isFileMutationToolName(toolName: string): boolean {
  return FILE_MUTATION_TOOL_NAME_SET.has(toolName);
}

export const CODE_EDITING_TOOL_NAMES: readonly string[] = [
  FILE_EDIT_TOOL_NAME,
  FILE_WRITE_TOOL_NAME,
  NOTEBOOK_EDIT_TOOL_NAME,
];

export const CODE_EDITING_TOOL_NAME_SET: ReadonlySet<string> = new Set(
  CODE_EDITING_TOOL_NAMES,
);

export function isCodeEditingToolName(toolName: string): boolean {
  return CODE_EDITING_TOOL_NAME_SET.has(toolName);
}

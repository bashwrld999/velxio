import axios from 'axios';
import { getApiBase } from '../lib/apiBase';

const api = axios.create({ withCredentials: true });
api.interceptors.request.use((config) => {
  config.baseURL = getApiBase();
  return config;
});

export interface CollabProjectSummary {
  id: string;
  name: string;
  created_at: number;
  last_activity: number;
  online: number;
}

export interface CollabStatus {
  enabled: boolean;
  max_initial_state_bytes: number;
}

export function collabWsBase(apiBase: string, pageUrl: string): string {
  const url = new URL(apiBase, pageUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/collab/ws`;
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

export function collabWsUrl(apiBase: string, projectId: string, pageUrl: string): string {
  return `${collabWsBase(apiBase, pageUrl)}/${encodeURIComponent(projectId)}`;
}

export function getCollabWebSocketUrl(projectId: string): string {
  return collabWsUrl(getApiBase(), projectId, window.location.href);
}

export async function getCollabStatus(): Promise<CollabStatus> {
  const { data } = await api.get<CollabStatus>('/collab/status');
  return data;
}

export async function getProjects(): Promise<CollabProjectSummary[]> {
  const { data } = await api.get<CollabProjectSummary[]>('/collab/projects');
  return data;
}

export async function getProject(id: string): Promise<CollabProjectSummary> {
  const { data } = await api.get<CollabProjectSummary>(`/collab/projects/${id}`);
  return data;
}

export async function createProject(
  name: string,
  initial_state: string,
): Promise<CollabProjectSummary> {
  const { data } = await api.post<CollabProjectSummary>('/collab/projects', {
    name,
    initial_state,
  });
  return data;
}

export async function renameProject(
  id: string,
  name: string,
): Promise<CollabProjectSummary> {
  const { data } = await api.patch<CollabProjectSummary>(`/collab/projects/${id}`, { name });
  return data;
}

export async function deleteProject(id: string): Promise<void> {
  await api.delete(`/collab/projects/${id}`);
}

export async function duplicateProject(id: string): Promise<CollabProjectSummary> {
  const { data } = await api.post<CollabProjectSummary>(
    `/collab/projects/${id}/duplicate`,
  );
  return data;
}

export interface CollabSnapshotSummary {
  id: number;
  created_at: number;
  size: number;
}

export async function listSnapshots(id: string): Promise<CollabSnapshotSummary[]> {
  const { data } = await api.get<CollabSnapshotSummary[]>(
    `/collab/projects/${id}/snapshots`,
  );
  return data;
}

export async function createSnapshot(id: string): Promise<CollabSnapshotSummary> {
  const { data } = await api.post<CollabSnapshotSummary>(
    `/collab/projects/${id}/snapshots`,
  );
  return data;
}

export async function restoreSnapshot(id: string, snapshotId: number): Promise<void> {
  await api.post(`/collab/projects/${id}/snapshots/${snapshotId}/restore`);
}

import type { Env } from '../env';
import type { AuthUser } from '../auth';
import {
  badRequest,
  conflict,
  notFound,
  nowIso,
  shanghaiDateKey,
} from '../util';
import { uuid } from '../crypto';

const MAX_FILE = 20 * 1024 * 1024;
const CHUNK_SIZE = 512 * 1024;
const SEVEN_DAYS = 7 * 24 * 3600 * 1000;

interface NoteRow {
  id: number;
  title: string;
  content: string;
  pinned: number;
  updated_at: string;
  version: number;
  deleted_at: string | null;
}

interface AttachmentRow {
  id: string;
  note_id: number | null;
  name: string;
  storage_key: string;
  size: number;
  media_type: string;
  uploaded_by: number | null;
  created_at: string;
  retired: number;
  chunk_count: number;
}

interface DraftRow {
  id: string;
  owner_id: number;
  note_id: number | null;
  source_version: number | null;
  version: number;
  title: string;
  content: string;
  pinned: number;
  updated_at: string;
  deleted_at: string | null;
  completed: number;
}

function noteView(n: NoteRow) {
  return {
    id: Number(n.id),
    version: Number(n.version),
    title: n.title,
    content: n.content,
    pinned: Boolean(n.pinned),
    updatedAt: n.updated_at,
    deletedAt: n.deleted_at,
  };
}

function attachmentView(a: AttachmentRow) {
  return {
    id: a.id,
    name: a.name,
    size: Number(a.size),
    mediaType: a.media_type,
  };
}

function cutoffIso(days = 7): string {
  return new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
}

async function getNote(env: Env, id: number): Promise<NoteRow | null> {
  return env.DB.prepare('SELECT * FROM guide_note WHERE id = ?').bind(id).first<NoteRow>();
}

async function activeNote(env: Env, id: number): Promise<NoteRow> {
  const note = await getNote(env, id);
  if (!note) throw notFound('便签不存在');
  if (note.deleted_at) throw notFound('便签已移入回收站');
  return note;
}

async function getAttachment(env: Env, id: string): Promise<AttachmentRow | null> {
  return env.DB.prepare('SELECT * FROM note_attachment WHERE id = ?').bind(id).first<AttachmentRow>();
}

async function noteAttachments(env: Env, noteId: number): Promise<AttachmentRow[]> {
  const rows = await env.DB.prepare('SELECT * FROM note_attachment WHERE note_id = ? ORDER BY id ASC')
    .bind(noteId).all<AttachmentRow>();
  return rows.results;
}

async function draftAttachments(env: Env, draftId: string): Promise<AttachmentRow[]> {
  const rows = await env.DB.prepare(
    `SELECT a.* FROM note_draft_attachment d JOIN note_attachment a ON a.id = d.attachment_id
      WHERE d.draft_id = ? ORDER BY a.id ASC`,
  ).bind(draftId).all<AttachmentRow>();
  return rows.results;
}

async function isInActiveDraft(env: Env, attachmentId: string, userId: number): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 AS ok FROM note_draft_attachment d JOIN note_draft n ON n.id = d.draft_id
      WHERE d.attachment_id = ? AND n.owner_id = ? AND n.deleted_at IS NULL LIMIT 1`,
  ).bind(attachmentId, userId).first();
  return Boolean(row);
}

async function accessibleAttachment(env: Env, aid: string, userId: number): Promise<AttachmentRow> {
  const a = await getAttachment(env, aid);
  if (!a) throw notFound('附件不存在');
  const inDraft = await isInActiveDraft(env, aid, userId);
  if (a.note_id != null && !inDraft) {
    const note = await getNote(env, Number(a.note_id));
    if (!note || note.deleted_at) throw notFound('附件不存在');
  }
  if (a.retired && !inDraft) throw notFound('附件已过期或已移除');
  if (a.note_id == null && !inDraft) {
    if (new Date(a.created_at).getTime() < Date.now() - SEVEN_DAYS) throw notFound('附件已过期或已移除');
    if (Number(a.uploaded_by) !== userId) throw notFound('附件不存在');
  }
  return a;
}

async function checkAttachmentForSave(
  env: Env,
  a: AttachmentRow,
  userId: number,
  noteId: number | null,
): Promise<AttachmentRow> {
  const inDraft = await isInActiveDraft(env, a.id, userId);
  if (a.note_id != null && !inDraft) {
    if (noteId == null || Number(a.note_id) !== noteId) throw badRequest('附件属于其他便签');
    const note = await getNote(env, Number(a.note_id));
    if (!note || note.deleted_at) throw notFound('附件不存在');
  }
  if (a.retired && !inDraft) throw notFound('附件已过期或已移除');
  if (a.note_id == null && !inDraft) {
    if (new Date(a.created_at).getTime() < Date.now() - SEVEN_DAYS) throw notFound('附件已过期或已移除');
    if (Number(a.uploaded_by) !== userId) throw notFound('附件不存在');
  }
  return a;
}

function validateInlineImages(content: string, selected: AttachmentRow[]) {
  const marker = /\[\[image:([a-zA-Z0-9-]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(content))) {
    const aid = match[1];
    const found = selected.find((a) => a.id === aid && a.media_type.startsWith('image/'));
    if (!found) throw badRequest('正文图片不存在或尚未上传，请重新添加');
  }
}

function validateTitleContent(title: unknown, content: unknown, allowEmpty = false) {
  const t = typeof title === 'string' ? title : '';
  const c = typeof content === 'string' ? content : '';
  if (!allowEmpty && !t.trim()) throw badRequest('标题不能为空');
  if (!allowEmpty && !c.trim()) throw badRequest('正文不能为空');
  if (t.length > 120) throw badRequest('标题最长 120 个字');
  if (c.length > 50000) throw badRequest('正文最长 50000 个字符');
  return { title: t.trim(), content: c };
}

function validateAttachmentIds(value: unknown, fallback: string[]): string[] {
  if (value === undefined || value === null) return fallback;
  if (!Array.isArray(value)) throw badRequest('附件列表格式不正确');
  const ids = value.map((v) => String(v));
  if (ids.length > 12) throw badRequest('每张便签最多 12 个附件');
  if (new Set(ids).size !== ids.length) throw badRequest('附件不能重复');
  if (ids.some((id) => !id)) throw badRequest('附件编号不能为空');
  return ids;
}

async function resolveSelected(
  env: Env,
  ids: string[],
  userId: number,
  noteId: number | null,
): Promise<AttachmentRow[]> {
  const sorted = [...ids].sort();
  const selected: AttachmentRow[] = [];
  for (const id of sorted) {
    const a = await getAttachment(env, id);
    if (!a) throw notFound('附件不存在');
    selected.push(await checkAttachmentForSave(env, a, userId, noteId));
  }
  return selected;
}

async function retireAttachment(env: Env, a: AttachmentRow, userId: number) {
  await env.DB.prepare(
    'UPDATE note_attachment SET note_id = NULL, retired = 1, uploaded_by = ?, created_at = ? WHERE id = ?',
  ).bind(userId, nowIso(), a.id).run();
}

async function completeDraft(env: Env, draft: DraftRow) {
  await env.DB.prepare('UPDATE note_draft SET deleted_at = ?, completed = 1, updated_at = ? WHERE id = ?')
    .bind(nowIso(), nowIso(), draft.id).run();
}

async function saveNoteInternal(
  env: Env,
  note: NoteRow | null,
  body: Record<string, unknown>,
  user: AuthUser,
): Promise<NoteRow> {
  const { title, content } = validateTitleContent(body.title, body.content);
  const pinned = Boolean(body.pinned);
  let draft: DraftRow | null = null;
  if (body.draftId != null) {
    draft = await env.DB.prepare('SELECT * FROM note_draft WHERE id = ?').bind(String(body.draftId)).first<DraftRow>();
    if (!draft || Number(draft.owner_id) !== user.id) throw notFound('草稿不存在');
    if (body.draftVersion == null || Number(body.draftVersion) !== Number(draft.version)) {
      throw conflict('草稿已在其他窗口更新，请保留本地内容后重新打开');
    }
    if (draft.deleted_at || draft.completed) throw conflict('草稿已删除、已发布或来源已改变，请重新打开');
    const expectedNoteId = note ? Number(note.id) : null;
    if ((draft.note_id == null ? null : Number(draft.note_id)) !== expectedNoteId
      || Number(draft.source_version ?? -1) !== Number(body.version ?? -1)) {
      throw conflict('草稿已删除、已发布或来源已改变，请重新打开');
    }
  }
  const previous = note ? await noteAttachments(env, Number(note.id)) : [];
  const previousIds = previous.map((a) => a.id);
  const selectedIds = validateAttachmentIds(body.attachmentIds, previousIds);
  const selected = await resolveSelected(env, selectedIds, user.id, note ? Number(note.id) : null);
  validateInlineImages(content, selected);
  const now = nowIso();
  let saved: NoteRow;
  if (!note) {
    const res = await env.DB.prepare(
      `INSERT INTO guide_note (title, content, pinned, updated_at, version, deleted_at)
       VALUES (?, ?, ?, ?, 0, NULL)`,
    ).bind(title, content, pinned ? 1 : 0, now).run();
    saved = (await getNote(env, Number(res.meta.last_row_id)))!;
  } else {
    const res = await env.DB.prepare(
      `UPDATE guide_note SET title = ?, content = ?, pinned = ?, updated_at = ?, version = version + 1
        WHERE id = ? AND version = ?`,
    ).bind(title, content, pinned ? 1 : 0, now, note.id, note.version).run();
    if (Number(res.meta.changes ?? 0) === 0) {
      throw conflict('便签已被更新，请关闭编辑后重新打开，避免覆盖其他人的修改');
    }
    saved = (await getNote(env, Number(note.id)))!;
  }
  const statements: D1PreparedStatement[] = [];
  for (const a of selected) {
    statements.push(env.DB.prepare('UPDATE note_attachment SET note_id = ?, retired = 0 WHERE id = ?')
      .bind(saved.id, a.id));
  }
  const kept = new Set(selected.map((a) => a.id));
  for (const a of previous) {
    if (!kept.has(a.id)) {
      statements.push(env.DB.prepare(
        'UPDATE note_attachment SET note_id = NULL, retired = 1, uploaded_by = ?, created_at = ? WHERE id = ?',
      ).bind(user.id, now, a.id));
    }
  }
  if (draft) {
    statements.push(env.DB.prepare('UPDATE note_draft SET deleted_at = ?, completed = 1, updated_at = ? WHERE id = ?')
      .bind(now, now, draft.id));
  }
  if (statements.length) await env.DB.batch(statements);
  return saved;
}

export async function createNote(env: Env, body: Record<string, unknown>, user: AuthUser) {
  const saved = await saveNoteInternal(env, null, body, user);
  return noteView(saved);
}

export async function updateNote(env: Env, id: number, body: Record<string, unknown>, user: AuthUser) {
  const note = await activeNote(env, id);
  if (body.version == null || Number(body.version) !== Number(note.version)) {
    throw conflict('便签已被更新，请关闭编辑后重新打开，避免覆盖其他人的修改');
  }
  const saved = await saveNoteInternal(env, note, body, user);
  return noteView(saved);
}

export async function pinNote(env: Env, id: number, body: Record<string, unknown>, user: AuthUser) {
  const note = await activeNote(env, id);
  if (body.version == null || Number(body.version) !== Number(note.version)) {
    throw conflict('便签已被更新，请关闭编辑后重新打开，避免覆盖其他人的修改');
  }
  const pinned = Boolean(body.pinned);
  const res = await env.DB.prepare(
    'UPDATE guide_note SET pinned = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?',
  ).bind(pinned ? 1 : 0, nowIso(), id, note.version).run();
  if (Number(res.meta.changes ?? 0) === 0) throw conflict();
  return noteView((await getNote(env, id))!);
}

export async function deleteNote(env: Env, id: number) {
  const note = await getNote(env, id);
  if (!note) throw notFound('便签不存在');
  if (!note.deleted_at) {
    await env.DB.prepare('UPDATE guide_note SET deleted_at = ?, updated_at = ? WHERE id = ?')
      .bind(nowIso(), nowIso(), id).run();
  }
}

export async function restoreNote(env: Env, id: number) {
  const note = await getNote(env, id);
  if (!note) throw notFound('便签不存在');
  if (!note.deleted_at) return noteView(note);
  if (new Date(note.deleted_at).getTime() <= Date.now() - SEVEN_DAYS) throw notFound('便签已超过 7 天保留期');
  await env.DB.prepare('UPDATE guide_note SET deleted_at = NULL, updated_at = ? WHERE id = ?')
    .bind(nowIso(), id).run();
  return noteView((await getNote(env, id))!);
}

let lastCleanup = 0;

export async function cleanupNotes(env: Env) {
  const now = Date.now();
  if (now - lastCleanup < 15 * 60 * 1000) return;
  lastCleanup = now;
  const cutoff = cutoffIso(7);
  const nowText = nowIso();
  // 超过 7 天的回收站草稿
  await env.DB.prepare('DELETE FROM note_draft WHERE deleted_at IS NOT NULL AND deleted_at <= ?').bind(cutoff).run();
  // 超过 7 天的回收站便签：先摘除附件，再删便签
  const oldNotes = await env.DB.prepare('SELECT id, deleted_at FROM guide_note WHERE deleted_at IS NOT NULL AND deleted_at <= ?')
    .bind(cutoff).all<{ id: number; deleted_at: string }>();
  for (const n of oldNotes.results) {
    await env.DB.batch([
      env.DB.prepare(
        'UPDATE note_attachment SET note_id = NULL, retired = 1, created_at = ? WHERE note_id = ?',
      ).bind(n.deleted_at, n.id),
      env.DB.prepare('DELETE FROM guide_note WHERE id = ?').bind(n.id),
    ]);
  }
  // 未被任何便签或草稿引用的过期附件（含已移除附件）
  await env.DB.prepare(
    `DELETE FROM note_blob WHERE attachment_id IN (
       SELECT a.id FROM note_attachment a
        WHERE a.note_id IS NULL AND a.created_at <= ?
          AND NOT EXISTS (SELECT 1 FROM note_draft_attachment d WHERE d.attachment_id = a.id)
     )`,
  ).bind(cutoff).run();
  await env.DB.prepare(
    `DELETE FROM note_attachment
      WHERE note_id IS NULL AND created_at <= ?
        AND NOT EXISTS (SELECT 1 FROM note_draft_attachment d WHERE d.attachment_id = note_attachment.id)`,
  ).bind(cutoff).run();
  void nowText;
}

export async function listNotes(env: Env) {
  await cleanupNotes(env);
  const rows = await env.DB.prepare(
    'SELECT * FROM guide_note WHERE deleted_at IS NULL ORDER BY pinned DESC, updated_at DESC, id DESC',
  ).all<NoteRow>();
  return rows.results.map(noteView);
}

export async function trashNotes(env: Env) {
  await cleanupNotes(env);
  const rows = await env.DB.prepare(
    'SELECT * FROM guide_note WHERE deleted_at IS NOT NULL AND deleted_at > ? ORDER BY deleted_at DESC',
  ).bind(cutoffIso(7)).all<NoteRow>();
  return rows.results.map(noteView);
}

export async function noteDetail(env: Env, id: number) {
  const note = await activeNote(env, id);
  const attachments = await noteAttachments(env, id);
  return { note: noteView(note), attachments: attachments.map(attachmentView) };
}

function mediaTypeFor(ext: string): string | null {
  switch (ext) {
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'gif': return 'image/gif';
    case 'webp': return 'image/webp';
    case 'pdf': return 'application/pdf';
    case 'txt': return 'text/plain';
    case 'zip': return 'application/zip';
    default: return null;
  }
}

function sniffImage(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  return null;
}

function imageDimensions(bytes: Uint8Array, type: string): { w: number; h: number } | null {
  if (type === 'image/png' && bytes.length >= 24) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { w: dv.getUint32(16), h: dv.getUint32(20) };
  }
  if (type === 'image/gif' && bytes.length >= 10) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { w: dv.getUint16(6, true), h: dv.getUint16(8, true) };
  }
  if (type === 'image/jpeg') {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const marker = bytes[i + 1];
      i += 2;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (i + 2 > bytes.length) break;
      const len = (bytes[i] << 8) | bytes[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (i + 7 > bytes.length) break;
        return { h: (bytes[i + 3] << 8) | bytes[i + 4], w: (bytes[i + 5] << 8) | bytes[i + 6] };
      }
      i += len;
    }
  }
  return null;
}

async function storeAttachment(env: Env, noteId: number | null, file: File, user: AuthUser) {
  if (file.size <= 0 || file.size > MAX_FILE) throw badRequest('附件大小须在 1 字节到 20 MB 之间');
  if (noteId != null) {
    const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM note_attachment WHERE note_id = ?').bind(noteId)
      .first<{ c: number }>();
    if (Number(count?.c ?? 0) >= 12) throw badRequest('每张便签最多 12 个附件');
  }
  let name = (file.name || 'attachment').replace(/\\/g, '/');
  name = name.substring(name.lastIndexOf('/') + 1).replace(/[\u0000-\u001f\u007f]/g, '_');
  if (!name.trim() || name.length > 200) throw badRequest('附件名称应为 1 到 200 个字符');
  const ext = name.includes('.') ? name.substring(name.lastIndexOf('.') + 1).toLowerCase() : '';
  let mediaType = mediaTypeFor(ext);
  if (!mediaType) throw badRequest('支持 PNG、JPG、GIF、WebP、PDF、TXT 和 ZIP');
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (['png', 'jpg', 'jpeg', 'gif'].includes(ext)) {
    const sniffed = sniffImage(bytes);
    if (!sniffed) throw badRequest('图片格式无效');
    const dims = imageDimensions(bytes, sniffed);
    if (dims && dims.w > 0 && dims.h > 0 && dims.w * dims.h > 40_000_000) throw badRequest('图片尺寸过大');
    mediaType = sniffed;
  }
  const id = uuid();
  const storageKey = `${shanghaiDateKey()}/attachment-${id}.${ext}`;
  const now = nowIso();
  const chunkCount = Math.ceil(bytes.length / CHUNK_SIZE);
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO note_attachment
       (id, note_id, name, storage_key, size, media_type, uploaded_by, created_at, retired, chunk_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    ).bind(id, noteId, name, storageKey, bytes.length, mediaType, user.id, now, chunkCount),
  ];
  for (let i = 0; i < chunkCount; i++) {
    const start = i * CHUNK_SIZE;
    const chunk = buffer.slice(start, Math.min(bytes.length, start + CHUNK_SIZE));
    statements.push(env.DB.prepare('INSERT INTO note_blob (attachment_id, chunk_no, data) VALUES (?, ?, ?)')
      .bind(id, i, chunk));
  }
  if (noteId != null) {
    statements.push(env.DB.prepare('UPDATE guide_note SET updated_at = ? WHERE id = ?').bind(now, noteId));
  }
  await env.DB.batch(statements);
  return attachmentView({ id, note_id: noteId, name, storage_key: storageKey, size: bytes.length, media_type: mediaType,
    uploaded_by: user.id, created_at: now, retired: 0, chunk_count: chunkCount });
}

export async function stageAttachment(env: Env, request: Request, user: AuthUser) {
  const pending = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM note_attachment
      WHERE note_id IS NULL AND retired = 0 AND uploaded_by = ? AND created_at > ?`,
  ).bind(user.id, cutoffIso(7)).first<{ c: number }>();
  if (Number(pending?.c ?? 0) >= 240) throw badRequest('待发布附件过多，请先整理草稿和未使用附件');
  const form = await request.formData();
  const file = form.get('file') as File | null;
  if (!file || typeof (file as unknown as { arrayBuffer?: unknown }).arrayBuffer !== 'function') {
    throw badRequest('缺少文件');
  }
  return storeAttachment(env, null, file, user);
}

export async function uploadNoteAttachment(env: Env, noteId: number, request: Request, user: AuthUser) {
  await activeNote(env, noteId);
  const form = await request.formData();
  const file = form.get('file') as File | null;
  if (!file || typeof (file as unknown as { arrayBuffer?: unknown }).arrayBuffer !== 'function') {
    throw badRequest('缺少文件');
  }
  return storeAttachment(env, noteId, file, user);
}

async function attachmentBytes(env: Env, a: AttachmentRow): Promise<Uint8Array> {
  const rows = await env.DB.prepare(
    'SELECT chunk_no, data FROM note_blob WHERE attachment_id = ? ORDER BY chunk_no ASC',
  ).bind(a.id).all<{ chunk_no: number; data: ArrayBuffer | number[] }>();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (const row of rows.results) {
    const u8 = row.data instanceof ArrayBuffer ? new Uint8Array(row.data) : new Uint8Array(row.data as number[]);
    chunks.push(u8);
    total += u8.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function attachmentResponse(a: AttachmentRow, bytes: Uint8Array, preview: boolean): Response {
  const headers = new Headers();
  headers.set('Content-Type', preview ? a.media_type : a.media_type);
  headers.set('Content-Length', String(bytes.length));
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  if (!preview) {
    const safe = a.name.replace(/["\r\n]/g, '_');
    headers.set('Content-Disposition', `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(a.name)}`);
  }
  return new Response(bytes, { status: 200, headers });
}

export async function downloadStagedAttachment(env: Env, aid: string, user: AuthUser, preview: boolean) {
  const a = await accessibleAttachment(env, aid, user.id);
  if (preview && !['image/png', 'image/jpeg', 'image/gif'].includes(a.media_type)) {
    throw badRequest('此附件不支持图片预览');
  }
  return attachmentResponse(a, await attachmentBytes(env, a), preview);
}

export async function downloadNoteAttachment(env: Env, noteId: number, aid: string, user: AuthUser) {
  await activeNote(env, noteId);
  const a = await getAttachment(env, aid);
  if (!a || Number(a.note_id) !== noteId) throw notFound('附件不存在');
  return attachmentResponse(a, await attachmentBytes(env, a), false);
}

export async function discardAttachment(env: Env, aid: string, user: AuthUser) {
  const a = await getAttachment(env, aid);
  if (!a) throw notFound('附件不存在');
  const inDraft = await isInActiveDraft(env, aid, user.id);
  if (a.note_id != null) throw badRequest('已发布附件请在编辑便签时移除');
  if (a.retired && !inDraft) throw notFound('附件已过期或已移除');
  if (Number(a.uploaded_by) !== user.id && !inDraft) throw notFound('附件不存在');
  await retireAttachment(env, a, user.id);
}

export async function deleteNoteAttachment(env: Env, noteId: number, aid: string, user: AuthUser) {
  const note = await activeNote(env, noteId);
  const a = await getAttachment(env, aid);
  if (!a || Number(a.note_id) !== noteId) throw notFound('附件不存在');
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare(
      'UPDATE guide_note SET content = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?',
    ).bind(note.content.replace(`[[image:${aid}]]`, ''), now, noteId, note.version),
    env.DB.prepare('UPDATE note_attachment SET note_id = NULL, retired = 1, uploaded_by = ?, created_at = ? WHERE id = ?')
      .bind(user.id, now, aid),
  ]);
}

// ---------------------------------------------------------------------------
// 草稿
// ---------------------------------------------------------------------------

async function draftView(env: Env, d: DraftRow) {
  const attachments = await draftAttachments(env, d.id);
  return {
    id: d.id,
    version: Number(d.version),
    noteId: d.note_id == null ? null : Number(d.note_id),
    sourceVersion: d.source_version == null ? null : Number(d.source_version),
    title: d.title,
    content: d.content,
    pinned: Boolean(d.pinned),
    updatedAt: d.updated_at,
    deletedAt: d.deleted_at,
    attachments: attachments.map(attachmentView),
  };
}

async function ownedDraft(env: Env, id: string, user: AuthUser): Promise<DraftRow> {
  const d = await env.DB.prepare('SELECT * FROM note_draft WHERE id = ?').bind(id).first<DraftRow>();
  if (!d || Number(d.owner_id) !== user.id) throw notFound('草稿不存在');
  return d;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

function validateDraftBody(body: Record<string, unknown>) {
  const title = typeof body.title === 'string' ? body.title : '';
  const content = typeof body.content === 'string' ? body.content : '';
  if (title.length > 120) throw badRequest('标题最长 120 个字');
  if (content.length > 50000) throw badRequest('正文最长 50000 个字符');
  const attachmentIds = validateAttachmentIds(body.attachmentIds, []);
  return { title, content, pinned: Boolean(body.pinned), attachmentIds };
}

async function resolveDraftAttachments(
  env: Env,
  ids: string[],
  userId: number,
  noteId: number | null,
): Promise<AttachmentRow[]> {
  const sorted = [...ids].sort();
  const selected: AttachmentRow[] = [];
  for (const id of sorted) {
    const a = await getAttachment(env, id);
    if (!a) throw notFound('附件不存在');
    const checked = await checkAttachmentForSave(env, a, userId, noteId);
    if (checked.note_id != null && (noteId == null || Number(checked.note_id) !== noteId)) {
      throw badRequest('附件属于其他便签');
    }
    selected.push(checked);
  }
  return selected;
}

async function replaceDraftLinks(env: Env, draftId: string, selected: AttachmentRow[], previous: AttachmentRow[], userId: number) {
  const statements: D1PreparedStatement[] = [
    env.DB.prepare('DELETE FROM note_draft_attachment WHERE draft_id = ?').bind(draftId),
  ];
  const kept = new Set(selected.map((a) => a.id));
  for (const a of selected) {
    statements.push(env.DB.prepare('INSERT OR IGNORE INTO note_draft_attachment (draft_id, attachment_id) VALUES (?, ?)')
      .bind(draftId, a.id));
  }
  for (const a of previous) {
    if (!kept.has(a.id) && a.note_id == null) {
      statements.push(env.DB.prepare(
        'UPDATE note_attachment SET note_id = NULL, retired = 1, uploaded_by = ?, created_at = ? WHERE id = ?',
      ).bind(userId, nowIso(), a.id));
    }
  }
  if (statements.length) await env.DB.batch(statements);
}

export async function listDrafts(env: Env, user: AuthUser) {
  await cleanupNotes(env);
  const rows = await env.DB.prepare(
    'SELECT * FROM note_draft WHERE owner_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC',
  ).bind(user.id).all<DraftRow>();
  return Promise.all(rows.results.map((d) => draftView(env, d)));
}

export async function listDraftTrash(env: Env, user: AuthUser) {
  await cleanupNotes(env);
  const rows = await env.DB.prepare(
    `SELECT * FROM note_draft WHERE owner_id = ? AND completed = 0 AND deleted_at IS NOT NULL AND deleted_at > ?
      ORDER BY deleted_at DESC`,
  ).bind(user.id, cutoffIso(7)).all<DraftRow>();
  return Promise.all(rows.results.map((d) => draftView(env, d)));
}

export async function saveDraft(env: Env, id: string, body: Record<string, unknown>, user: AuthUser) {
  if (!isUuid(id)) throw badRequest('草稿编号无效');
  const { title, content, pinned, attachmentIds } = validateDraftBody(body);
  const existing = await env.DB.prepare('SELECT * FROM note_draft WHERE id = ?').bind(id).first<DraftRow>();
  const now = nowIso();
  let noteId: number | null;
  let sourceVersion: number | null;
  if (!existing) {
    if (body.version != null) throw conflict('草稿已被清理，请另存为新草稿');
    const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM note_draft WHERE owner_id = ? AND deleted_at IS NULL')
      .bind(user.id).first<{ c: number }>();
    if (Number(count?.c ?? 0) >= 20) throw badRequest('最多保留 20 份草稿，请先整理草稿箱');
    noteId = body.noteId == null ? null : Number(body.noteId);
    sourceVersion = body.sourceVersion == null ? null : Number(body.sourceVersion);
    if (noteId != null) {
      await activeNote(env, noteId);
      if (sourceVersion == null) throw badRequest('编辑已有攻略须保留来源版本');
    }
    const selected = await resolveDraftAttachments(env, attachmentIds, user.id, noteId);
    validateInlineImages(content, selected);
    await env.DB.prepare(
      `INSERT INTO note_draft (id, owner_id, note_id, source_version, version, title, content, pinned, updated_at, deleted_at, completed)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, NULL, 0)`,
    ).bind(id, user.id, noteId, sourceVersion, title, content, pinned ? 1 : 0, now).run();
    await replaceDraftLinks(env, id, selected, [], user.id);
  } else {
    if (Number(existing.owner_id) !== user.id) throw notFound('草稿不存在');
    if (body.version == null || Number(body.version) !== Number(existing.version)) {
      throw conflict('草稿已在其他窗口更新，请保留本地内容后重新打开');
    }
    if (existing.deleted_at || existing.completed
      || (existing.note_id == null ? null : Number(existing.note_id)) !== (body.noteId == null ? null : Number(body.noteId))
      || (existing.source_version == null ? null : Number(existing.source_version)) !== (body.sourceVersion == null ? null : Number(body.sourceVersion))) {
      throw conflict('草稿已删除、已发布或来源已改变，请重新打开');
    }
    noteId = existing.note_id == null ? null : Number(existing.note_id);
    sourceVersion = existing.source_version == null ? null : Number(existing.source_version);
    if (noteId != null) {
      await activeNote(env, noteId);
      if (sourceVersion == null) throw badRequest('编辑已有攻略须保留来源版本');
    }
    const previous = await draftAttachments(env, id);
    const selected = await resolveDraftAttachments(env, attachmentIds, user.id, noteId);
    validateInlineImages(content, selected);
    const res = await env.DB.prepare(
      `UPDATE note_draft SET title = ?, content = ?, pinned = ?, updated_at = ?, version = version + 1
        WHERE id = ? AND version = ?`,
    ).bind(title, content, pinned ? 1 : 0, now, id, existing.version).run();
    if (Number(res.meta.changes ?? 0) === 0) throw conflict('草稿已在其他窗口更新，请保留本地内容后重新打开');
    await replaceDraftLinks(env, id, selected, previous, user.id);
  }
  const saved = await env.DB.prepare('SELECT * FROM note_draft WHERE id = ?').bind(id).first<DraftRow>();
  return draftView(env, saved!);
}

async function copyAttachment(env: Env, source: AttachmentRow, userId: number): Promise<AttachmentRow> {
  const newId = uuid();
  const ext = source.name.includes('.') ? source.name.substring(source.name.lastIndexOf('.') + 1).toLowerCase() : 'bin';
  const safeExt = /^[a-z0-9]{1,10}$/.test(ext) ? ext : 'bin';
  const now = nowIso();
  const storageKey = `${shanghaiDateKey()}/attachment-${newId}.${safeExt}`;
  const chunks = await env.DB.prepare(
    'SELECT chunk_no, data FROM note_blob WHERE attachment_id = ? ORDER BY chunk_no ASC',
  ).bind(source.id).all<{ chunk_no: number; data: ArrayBuffer | number[] }>();
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO note_attachment
       (id, note_id, name, storage_key, size, media_type, uploaded_by, created_at, retired, chunk_count)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 0, ?)`,
    ).bind(newId, source.name, storageKey, source.size, source.media_type, userId, now, chunks.results.length),
  ];
  for (const c of chunks.results) {
    statements.push(env.DB.prepare('INSERT INTO note_blob (attachment_id, chunk_no, data) VALUES (?, ?, ?)')
      .bind(newId, c.chunk_no, c.data));
  }
  await env.DB.batch(statements);
  return { ...source, id: newId, note_id: null, storage_key: storageKey, uploaded_by: userId, created_at: now, retired: 0,
    chunk_count: chunks.results.length };
}

export async function forkDraft(env: Env, body: Record<string, unknown>, user: AuthUser) {
  const { title, content, pinned, attachmentIds } = validateDraftBody(body);
  const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM note_draft WHERE owner_id = ? AND deleted_at IS NULL')
    .bind(user.id).first<{ c: number }>();
  if (Number(count?.c ?? 0) >= 20) throw badRequest('最多保留 20 份草稿，请先整理草稿箱');
  const pending = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM note_attachment
      WHERE note_id IS NULL AND retired = 0 AND uploaded_by = ? AND created_at > ?`,
  ).bind(user.id, cutoffIso(7)).first<{ c: number }>();
  if (Number(pending?.c ?? 0) + attachmentIds.length > 240) {
    throw badRequest('待发布附件过多，请先整理草稿和未使用附件');
  }
  const noteId = body.noteId == null ? null : Number(body.noteId);
  const sourceVersion = body.sourceVersion == null ? null : Number(body.sourceVersion);
  const selected = await resolveDraftAttachments(env, attachmentIds, user.id, noteId);
  validateInlineImages(content, selected);
  let newContent = content;
  const copied: AttachmentRow[] = [];
  for (const source of selected) {
    const copy = await copyAttachment(env, source, user.id);
    copied.push(copy);
    newContent = newContent.split(`[[image:${source.id}]]`).join(`[[image:${copy.id}]]`);
  }
  const id = uuid();
  const now = nowIso();
  await env.DB.prepare(
    `INSERT INTO note_draft (id, owner_id, note_id, source_version, version, title, content, pinned, updated_at, deleted_at, completed)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, NULL, 0)`,
  ).bind(id, user.id, noteId, sourceVersion, title, newContent, pinned ? 1 : 0, now).run();
  await replaceDraftLinks(env, id, copied, [], user.id);
  const saved = await env.DB.prepare('SELECT * FROM note_draft WHERE id = ?').bind(id).first<DraftRow>();
  return draftView(env, saved!);
}

export async function deleteDraft(env: Env, id: string, user: AuthUser) {
  const d = await ownedDraft(env, id, user);
  if (!d.deleted_at) {
    await env.DB.prepare('UPDATE note_draft SET deleted_at = ?, updated_at = ? WHERE id = ?')
      .bind(nowIso(), nowIso(), id).run();
  }
}

export async function restoreDraft(env: Env, id: string, user: AuthUser) {
  const d = await ownedDraft(env, id, user);
  if (d.completed || (d.deleted_at && new Date(d.deleted_at).getTime() <= Date.now() - SEVEN_DAYS)) {
    throw notFound('草稿已超过保留期或已发布');
  }
  await env.DB.prepare('UPDATE note_draft SET deleted_at = NULL, updated_at = ? WHERE id = ?')
    .bind(nowIso(), id).run();
  return draftView(env, (await env.DB.prepare('SELECT * FROM note_draft WHERE id = ?').bind(id).first<DraftRow>())!);
}

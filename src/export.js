import { promises as fs } from 'node:fs';
import path from 'node:path';

import { AssetStore, safeFileName } from './assets.js';

const yamlString = (value) =>
  '"' + String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

function formatDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function formatDuration(milliseconds) {
  const total = Number(milliseconds);
  if (!Number.isFinite(total) || total <= 0) return null;
  const days = Math.floor(total / 86400000);
  const hours = Math.floor((total % 86400000) / 3600000);
  const minutes = Math.floor((total % 3600000) / 60000);
  const parts = [];
  if (days) parts.push(days + ' d');
  if (hours) parts.push(hours + ' h');
  if (minutes || parts.length === 0) parts.push(minutes + ' min');
  return parts.join(' ');
}

/**
 * Turn one entry of card.customFields into readable text.
 * The type names come from the live API, not from the documentation. The API
 * uses "Single select" and "Voting", while the documentation says "Status" and
 * "Vote". Both spellings are handled.
 */
export function formatCustomField(entry, definition, lookup) {
  const type = definition?.type || entry.type || 'Unknown';
  const items = definition?.customFieldItems || [];
  const itemName = (id) => items.find((item) => item.customFieldItemId === id)?.name || id;
  const asList = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);

  switch (type) {
    case 'Rating': {
      const score = Number(entry.total ?? entry.value ?? 0);
      const stars = score > 0 ? ' (' + '*'.repeat(Math.min(5, Math.round(score))) + ')' : '';
      return score + ' / 5' + stars;
    }
    case 'Checkbox':
      return entry.value ? 'yes' : 'no';
    case 'Members':
      return asList(entry.value).map((id) => lookup.userName(id)).join(', ') || '-';
    case 'Created by':
      return lookup.userName(entry.value) || '-';
    case 'Voting':
    case 'Vote': {
      const voters = asList(entry.value).map((id) => lookup.userName(id));
      const count = entry.total ?? voters.length;
      return count + ' vote(s)' + (voters.length ? ': ' + voters.join(', ') : '');
    }
    case 'Tags':
      return asList(entry.value).map((id) => lookup.tagName(id)).join(', ') || '-';
    case 'Single select':
    case 'Multiple select':
    case 'Status':
      return asList(entry.value).map(itemName).join(', ') || '-';
    case 'Relations':
      return asList(entry.value).join(', ') || '-';
    case 'Link':
      return entry.value?.url ? '[' + (entry.value.text || entry.value.url) + '](' + entry.value.url + ')' : '-';
    case 'Date':
    case 'Date created':
      return formatDate(entry.value) || '-';
    case 'Timeline': {
      const start = formatDate(entry.value?.startDate);
      const end = formatDate(entry.value?.endDate);
      return start || end ? (start || '?') + ' to ' + (end || '?') : '-';
    }
    case 'Time': {
      const reports = entry.reports ? Object.values(entry.reports) : [];
      const total = reports.reduce((sum, report) => sum + Number(report.value || 0), 0);
      return formatDuration(total) || '0 min';
    }
    case 'Progress': {
      const current = entry.value?.current ?? entry.value;
      const total = entry.value?.total;
      if (current == null) return '-';
      return total != null ? current + ' / ' + total : String(current);
    }
    case 'Number':
    case 'Sequential ID':
      return entry.total ?? entry.value ?? '-';
    case 'Color':
    case 'Text':
      return entry.value || '-';
    default:
      if (entry.value === undefined && entry.total === undefined) return '-';
      return typeof entry.value === 'object'
        ? JSON.stringify(entry.value)
        : String(entry.value ?? entry.total);
  }
}

function attachmentUrl(attachment) {
  return attachment?.fileURL || attachment?.fileUrl || attachment?.url || attachment?.href || null;
}

function attachmentName(attachment) {
  return attachment?.name || attachment?.fileName || attachment?.filename || null;
}

/** Read the reference data once and keep it for every card in the run. */
export async function buildLookup(api, { verbose = false } = {}) {
  const safely = async (label, promise) => {
    try {
      return await promise;
    } catch (error) {
      if (verbose) process.stderr.write('[lookup] could not read ' + label + ': ' + error.message + '\n');
      return [];
    }
  };

  const [users, customFields, tags] = await Promise.all([
    safely('users', api.users()),
    safely('custom fields', api.customFields()),
    safely('tags', api.tags()),
  ]);

  const userById = new Map(users.map((user) => [user.userId, user]));
  const fieldById = new Map(customFields.map((field) => [field.customFieldId, field]));
  const tagById = new Map(tags.map((tag) => [tag.tagId, tag]));

  return {
    users,
    customFields,
    tags,
    userName: (id) => userById.get(id)?.name || id || 'unknown user',
    userEmail: (id) => userById.get(id)?.email || null,
    fieldDefinition: (id) => fieldById.get(id) || null,
    tagName: (id) => tagById.get(id)?.name || id,
  };
}

function renderTags(card, lookup) {
  const raw = card.tags || [];
  return raw.map((tag) => (typeof tag === 'string' ? lookup.tagName(tag) : tag?.name || String(tag)));
}

/**
 * Export one card to <outputDir>/<label>/card.md plus an assets directory.
 */
export async function exportCard({ api, lookup, cards, label, outputDir, verbose = false }) {
  const card = cards[0];
  const cardDir = path.join(outputDir, safeFileName(label, 'card'));
  const assets = new AssetStore({
    directory: path.join(cardDir, 'assets'),
    relativePrefix: 'assets',
    api,
    verbose,
  });

  await fs.mkdir(cardDir, { recursive: true });

  const comments = await api.comments(card.cardCommonId);
  comments.sort((a, b) => new Date(a.created || 0) - new Date(b.created || 0));

  // Every board placement of the same card, with its column. The first
  // collection found also gives the deep link back to the Favro web app.
  const placements = [];
  let collectionId = null;
  for (const entity of cards) {
    if (!entity.widgetCommonId) continue;
    const widget = await api.widget(entity.widgetCommonId);
    const column = entity.columnId ? await api.column(entity.columnId) : null;
    if (!collectionId && widget?.collectionIds?.length) collectionId = widget.collectionIds[0];
    placements.push({
      widget: widget?.name || entity.widgetCommonId,
      column: column?.name || entity.columnId || '-',
      archived: Boolean(entity.archived),
    });
  }

  // The card URL: <webUrl>/organization/<orgId>/<collectionId>?card=<display id>.
  // The tool builds it only when the collection is known, so it is not a guess.
  const webUrl = (api.webUrl || 'https://favro.com').replace(/\/+$/, '');
  const cardUrl = collectionId
    ? `${webUrl}/organization/${card.organizationId}/${collectionId}?card=${encodeURIComponent(label)}`
    : null;

  const description = await assets.localiseText(card.detailedDescription || '');

  const localisedComments = [];
  for (const comment of comments) {
    const body = await assets.localiseText(comment.comment || '');
    const files = [];
    for (const attachment of comment.attachments || []) {
      const url = attachmentUrl(attachment);
      if (!url) continue;
      const record = await assets.download(url, attachmentName(attachment));
      files.push({ name: attachmentName(attachment) || url, record, url });
    }
    localisedComments.push({ comment, body, files });
  }

  const cardAttachments = [];
  for (const attachment of card.attachments || []) {
    const url = attachmentUrl(attachment);
    if (!url) continue;
    const record = await assets.download(url, attachmentName(attachment));
    cardAttachments.push({
      name: attachmentName(attachment) || record?.fileName || url,
      record,
      url,
    });
  }

  const tagNames = renderTags(card, lookup);
  const assignees = (card.assignments || []).map((assignment) => ({
    name: lookup.userName(assignment.userId),
    completed: Boolean(assignment.completed),
  }));

  const customFieldRows = (card.customFields || []).map((entry) => {
    const definition = lookup.fieldDefinition(entry.customFieldId);
    return {
      name: definition?.name || entry.customFieldId,
      type: definition?.type || entry.type || 'Unknown',
      value: formatCustomField(entry, definition, lookup),
    };
  });

  const ratingRows = customFieldRows.filter((row) => row.type === 'Rating');

  // ---- Markdown ----
  const lines = [];
  lines.push('---');
  lines.push('title: ' + yamlString(card.name));
  lines.push('sequentialId: ' + yamlString(label));
  lines.push('cardId: ' + yamlString(card.cardId));
  lines.push('cardCommonId: ' + yamlString(card.cardCommonId));
  lines.push('organizationId: ' + yamlString(card.organizationId));
  if (cardUrl) lines.push('url: ' + yamlString(cardUrl));
  if (card.startDate) lines.push('startDate: ' + yamlString(formatDate(card.startDate)));
  if (card.dueDate) lines.push('dueDate: ' + yamlString(formatDate(card.dueDate)));
  lines.push('archived: ' + Boolean(card.archived));
  if (tagNames.length) lines.push('tags: [' + tagNames.map(yamlString).join(', ') + ']');
  if (assignees.length) {
    lines.push('assignees: [' + assignees.map((person) => yamlString(person.name)).join(', ') + ']');
  }
  // A card can carry several Rating fields with the same name, one per board.
  // They go into one list, because duplicate YAML keys are invalid.
  if (ratingRows.length) {
    lines.push('ratings: [' + ratingRows.map((row) => yamlString(row.name + ': ' + row.value)).join(', ') + ']');
  }
  lines.push('commentCount: ' + comments.length);
  lines.push('attachmentCount: ' + cardAttachments.length);
  lines.push('exportedAt: ' + yamlString(new Date().toISOString()));
  lines.push('---');
  lines.push('');
  lines.push('# ' + label + ' ' + card.name);
  lines.push('');
  if (cardUrl) {
    lines.push('[Open in Favro](' + cardUrl + ')');
    lines.push('');
  }

  if (placements.length) {
    lines.push('## Board placement');
    lines.push('');
    lines.push('| Board | Column | Archived |');
    lines.push('| --- | --- | --- |');
    for (const placement of placements) {
      lines.push(
        '| ' + placement.widget + ' | ' + placement.column + ' | ' + (placement.archived ? 'yes' : 'no') + ' |'
      );
    }
    lines.push('');
  }

  const facts = [];
  if (tagNames.length) facts.push('| Tags | ' + tagNames.join(', ') + ' |');
  if (assignees.length) {
    const text = assignees
      .map((person) => person.name + (person.completed ? ' (done)' : ''))
      .join(', ');
    facts.push('| Assignees | ' + text + ' |');
  }
  if (card.startDate) facts.push('| Start date | ' + formatDate(card.startDate) + ' |');
  if (card.dueDate) facts.push('| Due date | ' + formatDate(card.dueDate) + ' |');
  const timeOnBoard = formatDuration(card.timeOnBoard?.time);
  if (timeOnBoard) {
    facts.push('| Time on board | ' + timeOnBoard + (card.timeOnBoard?.isStopped ? ' (stopped)' : '') + ' |');
  }
  if (card.favroAttachments?.length) {
    facts.push('| Linked Favro items | ' + card.favroAttachments.length + ' |');
  }

  if (facts.length) {
    lines.push('## Card data');
    lines.push('');
    lines.push('| Field | Value |');
    lines.push('| --- | --- |');
    lines.push(...facts);
    lines.push('');
  }

  if (customFieldRows.length) {
    lines.push('## Custom fields');
    lines.push('');
    lines.push('| Field | Type | Value |');
    lines.push('| --- | --- | --- |');
    for (const row of customFieldRows) {
      lines.push('| ' + row.name + ' | ' + row.type + ' | ' + String(row.value).replace(/\|/g, '\\|') + ' |');
    }
    lines.push('');
  }

  lines.push('## Description');
  lines.push('');
  lines.push(description.trim() ? description.trim() : '_The card has no description._');
  lines.push('');

  const tasklists = card.tasklists || [];
  if (tasklists.length) {
    lines.push('## Tasks');
    lines.push('');
    for (const tasklist of tasklists) {
      if (tasklist.name) lines.push('### ' + tasklist.name);
      for (const task of tasklist.tasks || []) {
        lines.push('- [' + (task.completed ? 'x' : ' ') + '] ' + task.name);
      }
      lines.push('');
    }
  }

  if (cardAttachments.length) {
    lines.push('## Attachments');
    lines.push('');
    for (const file of cardAttachments) {
      if (file.record) {
        lines.push('- [' + file.name + '](' + file.record.relativePath + ') (' + file.record.bytes + ' bytes)');
      } else {
        lines.push('- ' + file.name + ' (download failed, source: ' + file.url + ')');
      }
    }
    lines.push('');
  }

  lines.push('## Comments');
  lines.push('');
  if (localisedComments.length === 0) {
    lines.push('_The card has no comments._');
    lines.push('');
  }
  for (const [index, item] of localisedComments.entries()) {
    const author = lookup.userName(item.comment.userId);
    const created = formatDate(item.comment.created) || 'unknown date';
    const edited = item.comment.lastUpdated ? ' (edited ' + formatDate(item.comment.lastUpdated) + ')' : '';
    lines.push('### Comment ' + (index + 1) + ' - ' + author + ' - ' + created + edited);
    lines.push('');
    lines.push(item.body.trim() || '_empty comment_');
    lines.push('');
    for (const file of item.files) {
      if (file.record) {
        lines.push('- Attachment: [' + file.name + '](' + file.record.relativePath + ')');
      } else {
        lines.push('- Attachment: ' + file.name + ' (download failed)');
      }
    }
    if (item.files.length) lines.push('');
  }

  if (assets.failures.length) {
    lines.push('## Download problems');
    lines.push('');
    lines.push('These files did not download. A Favro link expires after a short time. Export the card again.');
    lines.push('');
    for (const failure of assets.failures) {
      lines.push('- ' + failure.reason + ': ' + failure.url);
    }
    lines.push('');
  }

  const markdownPath = path.join(cardDir, 'card.md');
  await fs.writeFile(markdownPath, lines.join('\n'), 'utf8');

  const rawPath = path.join(cardDir, 'card.raw.json');
  await fs.writeFile(
    rawPath,
    JSON.stringify({ cards, comments, exportedAt: new Date().toISOString() }, null, 2),
    'utf8'
  );

  return {
    cardDir,
    markdownPath,
    rawPath,
    cardUrl,
    assetCount: assets.byUrl.size,
    failedAssets: assets.failures.length,
    commentCount: comments.length,
  };
}

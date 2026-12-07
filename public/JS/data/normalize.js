import { countryKey } from '../i18n/countries.js';

export const canonical = (value) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘]/g, "'")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

/** Méthode des plus forts restes, stable en cas d’égalité. */
export function apportion(counts, size) {
  const total = counts.reduce((sum, item) => sum + item.count, 0);
  if (!total || !Number.isInteger(size) || size < 0)
    throw new Error('Répartition normalisée invalide');
  const allocated = counts.map((item, index) => ({
    ...item,
    index,
    quota: (item.count / total) * size,
    allocated: Math.floor((item.count / total) * size),
  }));
  const remaining = size - allocated.reduce((sum, item) => sum + item.allocated, 0);
  const ranked = [...allocated].sort(
    (a, b) => b.quota - b.allocated - (a.quota - a.allocated) || a.index - b.index,
  );
  for (let index = 0; index < remaining; index++) ranked[index].allocated++;
  return allocated.map(({ index, quota, ...item }) => item);
}
export function buildTypical(records, authors, types, size = 100) {
  const allocations = apportion(
    authors.map((author) => ({
      id: author.id,
      count: records.filter((record) => record.author === author.id).length,
    })),
    size,
  );
  const typical = [];
  for (const author of allocations) {
    if (!author.allocated) continue;
    const counts = types.map((type) => ({
      id: type.id,
      count: records.filter(
        (record) => record.author === author.id && record.violenceType === type.id,
      ).length,
    }));
    for (const type of apportion(counts, author.allocated))
      for (let index = 0; index < type.allocated; index++) {
        typical.push({
          id: 'TYPICAL-' + String(typical.length + 1).padStart(3, '0'),
          author: author.id,
          violenceType: type.id,
          representative: true,
          typicalOrder: typical.length,
        });
      }
  }
  return typical;
}
export function normalizeEvents(
  rows,
  countries,
  schema,
  { size = 100, year: configuredYear } = {},
) {
  assertPlainData(rows);
  if (!Array.isArray(rows) || !rows.length)
    throw new Error('Le fichier doit contenir une liste de cas.');
  if (rows.length > DATA_LIMITS.records) throw new Error('Le fichier dépasse la limite de cas.');
  const sourceYears = [
    ...new Set(
      rows.flatMap((row) => {
        const match = String(row.date).match(/\b20\d{2}\b/);
        return match ? [Number(match[0])] : [];
      }),
    ),
  ];
  const fallbackYear =
    sourceYears.length === 1 ? sourceYears[0] : sourceYears.length ? undefined : configuredYear;
  const undatedRows = [];
  const authors = new Map(schema.authors.map((item) => [canonical(item.sourceLabel), item]));
  const types = new Map(schema.violenceTypes.map((item) => [canonical(item.sourceLabel), item]));
  const countryIndex = new Map(
    Object.entries(countries).map(([name, value]) => [
      countryKey(name),
      { ...value, name: value.name || name },
    ]),
  );
  const duplicates = new Map();
  const records = rows
    .map((row, index) => {
      const line = index + 1,
        country = countryIndex.get(countryKey(row.pays)),
        author = authors.get(canonical(row.auteur)),
        type = types.get(canonical(row.categorie));
      if (!country)
        throw new Error(
          'Ligne ' +
            line +
            ' : pays non reconnu — ' +
            row.pays +
            '. Utilisez son nom français, anglais ou son code ISO à deux lettres.',
        );
      if (!author) throw new Error('Ligne ' + line + ' : auteur inconnu — ' + row.auteur);
      if (!type) throw new Error('Ligne ' + line + ' : catégorie inconnue — ' + row.categorie);
      const date = canonical(row.date);
      const unspecified = [
        '',
        'non precise',
        'non precisee',
        'non renseigne',
        'non renseignee',
        'inconnu',
        'inconnue',
        'unknown',
        'unspecified',
        'n/a',
      ].includes(date);
      const year =
        Number(String(row.date).match(/\b20\d{2}\b/)?.[0]) ||
        (unspecified ? fallbackYear : undefined);
      if (!Number.isInteger(year) || year < 1900 || year > 2100)
        throw new Error('Ligne ' + line + ' : année absente ou invalide de la date.');
      if (unspecified) undatedRows.push(line);
      const key = JSON.stringify(row),
        group = duplicates.get(key) || [];
      group.push(line);
      duplicates.set(key, group);
      return {
        country: country.name,
        countryCode: country.id,
        year,
        author: author.id,
        violenceType: type.id,
      };
    })
    .sort(
      (a, b) =>
        a.countryCode.localeCompare(b.countryCode) ||
        a.year - b.year ||
        a.author.localeCompare(b.author) ||
        a.violenceType.localeCompare(b.violenceType),
    )
    .map((record, index) => ({ id: 'CASE-' + String(index + 1).padStart(4, '0'), ...record }));
  const catalog = (items, key) =>
    items
      .map(({ id, labelKey, shortKey, color }) => ({
        id,
        labelKey,
        shortKey,
        color,
        count: records.filter((record) => record[key] === id).length,
      }))
      .filter((item) => item.count)
      .sort(
        (a, b) =>
          b.count - a.count ||
          items.findIndex((x) => x.id === a.id) - items.findIndex((x) => x.id === b.id),
      );
  const authorCatalog = catalog(schema.authors, 'author'),
    typeCatalog = catalog(schema.violenceTypes, 'violenceType');
  const years = [...new Set(records.map((record) => record.year))].sort(),
    countriesCount = new Set(records.map((record) => record.countryCode)).size;
  const metadata = {
    schemaVersion: 2,
    anonymized: true,
    synthetic: false,
    unit: 'case',
    year: years.length === 1 ? years[0] : years.join('–'),
    years,
    cases: records.length,
    countries: countriesCount,
    authors: authorCatalog,
    violenceTypes: typeCatalog,
    typical: {
      size,
      method: 'largest-remainder-by-author-then-category',
    },
  };
  return {
    metadata,
    records,
    typical: buildTypical(records, authorCatalog, typeCatalog, size),
    audit: {
      identicalRows: [...duplicates.values()].filter((group) => group.length > 1),
      undatedRows,
      ...(undatedRows.length ? { undatedYear: fallbackYear } : {}),
    },
  };
}
import { DATA_LIMITS, assertPlainData } from '../core/security.js';

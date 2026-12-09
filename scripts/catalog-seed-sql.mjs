#!/usr/bin/env node
// Prints SQL that loads the public starter catalog (server/catalog.json) into an empty D1 database.
// Existing rows are left untouched. Contains no student data.
import { readFileSync } from 'node:fs'

const catalog = JSON.parse(readFileSync(new URL('../server/catalog.json', import.meta.url), 'utf8'))
const { settings = {}, grades = [], news = [], digitalCourses: _ignored, ...root } = catalog

const quote = (value) => typeof value === 'number'
  ? String(value)
  : `'${String(value).replaceAll("'", "''")}'`
const insert = (table, row) => console.log(
  `INSERT OR IGNORE INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(quote).join(', ')});`,
)

insert('catalog_settings', { id: 1, settings_json: JSON.stringify(settings), root_json: JSON.stringify(root) })
grades.forEach(({ id, name, title, stage, schedule = [], subjects = [], ...extra }, position) => {
  insert('catalog_grades', {
    id, name, title, stage, position,
    schedule_json: JSON.stringify(schedule), extra_json: JSON.stringify(extra),
  })
  subjects.forEach(({ id: subjectId, name: subjectName, teachers = [], price, currency, ...rest }, index) => {
    insert('catalog_subjects', {
      grade_id: id, id: subjectId, name: subjectName, teachers_json: JSON.stringify(teachers),
      price, currency, position: index, extra_json: JSON.stringify(rest),
    })
  })
})
news.forEach((item, position) => {
  insert('news_items', { id: item.id, position, item_json: JSON.stringify(item) })
})

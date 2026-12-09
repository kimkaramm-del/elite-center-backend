// Same rules as validGradeCatalog in server/admin-api.js.
export function validGradeCatalog(catalog) {
  const gradeIds = new Set()
  return catalog && typeof catalog === 'object' && !Array.isArray(catalog) &&
    Array.isArray(catalog.grades) && catalog.grades.length <= 20 &&
    catalog.grades.every((grade) => {
      if (!grade || typeof grade !== 'object' || Array.isArray(grade)) return false
      if (gradeIds.has(grade.id)) return false
      gradeIds.add(grade.id)
      const subjectIds = new Set()
      return (
        Number.isInteger(grade.id) && grade.id >= 1 && grade.id <= 20 &&
        typeof grade.name === 'string' && grade.name.trim().length > 0 && grade.name.trim().length <= 100 &&
        typeof grade.title === 'string' && grade.title.trim().length > 0 && grade.title.trim().length <= 100 &&
        typeof grade.stage === 'string' && grade.stage.trim().length > 0 && grade.stage.trim().length <= 100 &&
        Array.isArray(grade.subjects) && grade.subjects.length <= 100 &&
        grade.subjects.every((subject) => {
          if (!subject || typeof subject !== 'object' || Array.isArray(subject)) return false
          if (subjectIds.has(subject.id)) return false
          subjectIds.add(subject.id)
          return (
            typeof subject.id === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(subject.id) &&
            typeof subject.name === 'string' && subject.name.trim().length > 0 && subject.name.trim().length <= 100 &&
            Number.isFinite(Number(subject.price)) && Number(subject.price) >= 0 &&
            typeof subject.currency === 'string' && subject.currency.length <= 8 &&
            Array.isArray(subject.teachers) && subject.teachers.every((teacher) => typeof teacher === 'string' && teacher.length <= 100)
          )
        })
      )
    }) &&
    (!catalog.news || Array.isArray(catalog.news) && catalog.news.length <= 500 && catalog.news.every((item) =>
      item && typeof item === 'object' && !Array.isArray(item) &&
      typeof item.id === 'string' && /^[\w-]{1,100}$/.test(item.id) &&
      typeof item.title === 'string' && item.title.trim().length > 0 && item.title.length <= 150 &&
      typeof (item.description ?? item.summary) === 'string' && (item.description ?? item.summary).length <= 1000 &&
      typeof (item.link ?? '') === 'string' && (item.link ?? '').length <= 500 &&
      (!item.link || (() => {
        try { return ['http:', 'https:'].includes(new URL(item.link).protocol) } catch { return false }
      })())
    )) &&
    catalog.settings && typeof catalog.settings === 'object' && !Array.isArray(catalog.settings)
}

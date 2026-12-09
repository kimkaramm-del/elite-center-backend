// Same rules as server/admin-api.js.
function normalizedEnrollmentLabel(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('ar')
}

export function isEnrolledForMark(subscription, requests, grade, subject) {
  const registration = requests.find((item) => item.id === subscription.requestId)
  const storedGradeId = subscription.gradeId ?? registration?.gradeId
  const gradeId = Number(storedGradeId)
  const gradeLabels = [grade.name, grade.title].map(normalizedEnrollmentLabel)
  const subscriptionGrade = normalizedEnrollmentLabel(subscription.grade)
  const registrationGrade = normalizedEnrollmentLabel(registration?.gradeTitle)
  const hasGradeId = storedGradeId !== undefined && storedGradeId !== null && Number.isInteger(gradeId)
  const matchesGrade = hasGradeId
    ? gradeId === grade.id
    : gradeLabels.includes(subscriptionGrade) || gradeLabels.includes(registrationGrade)
  if (!matchesGrade) return false

  const subjectIds = [
    ...(Array.isArray(subscription.subjectIds) ? subscription.subjectIds : []),
    ...(Array.isArray(registration?.subjectIds) ? registration.subjectIds : []),
  ]
  const subjectNames = [
    ...(Array.isArray(subscription.subjectNames) ? subscription.subjectNames : []),
    ...(Array.isArray(registration?.subjectNames) ? registration.subjectNames : []),
  ].map(normalizedEnrollmentLabel)
  if (!subjectIds.length && !subjectNames.length) return true
  return subjectIds.includes(subject.id) || subjectNames.includes(normalizedEnrollmentLabel(subject.name))
}

export function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

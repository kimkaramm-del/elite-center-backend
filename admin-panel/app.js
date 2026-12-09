(() => {
  'use strict'

  const apiBase = window.ELITE_ADMIN_CONFIG?.apiBaseUrl
  const loginPanel = document.querySelector('#login-panel')
  const loginForm = document.querySelector('#login-form')
  const dashboard = document.querySelector('#dashboard')
  const logoutButton = document.querySelector('#logout')
  const notice = document.querySelector('#notice')
  const summary = document.querySelector('#summary')
  const view = document.querySelector('#view')
  let currentData
  let activeView = 'requests'
  let currentRole = 'admin'
  let staffToken = sessionStorage.getItem('elite_staff_session') || ''
  let lastRefreshAt = null

  function isAdmin() {
    return currentRole === 'admin'
  }

  function syncNavigation() {
    document.querySelectorAll('.tab').forEach((tab) => {
      const isActive = tab.dataset.view === activeView
      tab.classList.toggle('active', isActive)
      if (isActive) tab.setAttribute('aria-current', 'page')
      else tab.removeAttribute('aria-current')
    })
  }

  function configureRole(role) {
    currentRole = role
    const allowedViews = {
      admin: ['requests', 'subscriptions', 'teachers', 'announcements', 'moderation', 'marks', 'attendance', 'rewards', 'catalog'],
      teacher: ['marks', 'attendance', 'rewards'],
      staff: ['requests', 'subscriptions', 'announcements', 'moderation', 'marks', 'attendance'],
    }[role] || ['attendance']
    document.querySelectorAll('.tab').forEach((tab) => {
      tab.classList.toggle('hidden', !allowedViews.includes(tab.dataset.view))
    })
    if (!allowedViews.includes(activeView)) activeView = allowedViews[0]
    syncNavigation()
  }

  function showNotice(message, isError = false) {
    notice.textContent = message
    notice.classList.toggle('error', isError)
    notice.classList.remove('hidden')
    clearTimeout(showNotice.timer)
    showNotice.timer = setTimeout(hideNotice, isError ? 7000 : 4200)
  }

  function hideNotice() {
    notice.classList.add('hidden')
  }

  function prefersReducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }

  function closeDialogAnimated(dialog) {
    if (!dialog.open) return
    if (prefersReducedMotion()) {
      dialog.close()
      return
    }
    dialog.classList.add('is-closing')
    setTimeout(() => dialog.close(), 140)
  }

  async function api(path, { method = 'GET', body } = {}) {
    if (!apiBase) throw new Error('عنوان API غير مضبوط في إعدادات النشر.')
    const headers = { accept: 'application/json' }
    if (staffToken) headers.authorization = `Bearer ${staffToken}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (method !== 'GET' && method !== 'HEAD') headers['X-Elite-CSRF'] = '1'
    let response
    try {
      response = await fetch(`${apiBase}${path}`, {
        method,
        headers,
        credentials: 'include',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch {
      throw new Error('تعذر الاتصال بالخادم. تحقق من الاتصال وإعداد CORS في API.')
    }
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(payload.error || `فشل الطلب (${response.status}).`)
    return payload
  }

  function element(tag, text, className) {
    const node = document.createElement(tag)
    if (text !== undefined && text !== null) node.textContent = String(text)
    if (className) node.className = className
    return node
  }

  function button(label, action, style = 'secondary') {
    const node = element('button', label, `button small ${style}`)
    node.type = 'button'
    node.addEventListener('click', async () => {
      node.disabled = true
      hideNotice()
      try {
        await action()
        await refreshData()
        render()
      } catch (error) {
        showNotice(error.message, true)
      } finally {
        node.disabled = false
      }
    })
    return node
  }

  function cell(row, value) {
    const item = element('td', value || '—')
    row.append(item)
    return item
  }

  function table(headers, rows) {
    if (!rows.length) return element('p', 'لا توجد بيانات لعرضها.', 'empty')
    const wrap = element('div', undefined, 'table-wrap')
    const toolbar = element('div', undefined, 'table-toolbar')
    const search = element('input')
    search.type = 'search'
    search.placeholder = 'بحث سريع في الجدول'
    search.setAttribute('aria-label', 'بحث في الجدول')
    const count = element('span', `${rows.length} سجل`, 'table-count')
    toolbar.append(search, count)
    wrap.append(toolbar)
    const tableElement = element('table')
    const head = element('thead')
    const headerRow = element('tr')
    for (const header of headers) headerRow.append(element('th', header))
    head.append(headerRow)
    const body = element('tbody')
    for (const row of rows) {
      row.classList.add('data-row')
      body.append(row)
    }
    search.addEventListener('input', () => {
      const query = search.value.trim().toLocaleLowerCase('ar')
      let visible = 0
      for (const row of rows) {
        const matches = !query || row.textContent.toLocaleLowerCase('ar').includes(query)
        row.classList.toggle('filtered-out', !matches)
        if (matches) visible += 1
      }
      count.textContent = query ? `${visible} من ${rows.length} سجل` : `${rows.length} سجل`
    })
    tableElement.append(head, body)
    wrap.append(tableElement)
    return wrap
  }

  function createLoadingOverlay() {
    const overlay = element('div', undefined, 'loading-overlay')
    overlay.setAttribute('role', 'status')
    overlay.setAttribute('aria-label', 'جارٍ تحديث بيانات اللوحة')
    for (let index = 0; index < 3; index += 1) {
      const line = element('div', undefined, 'loading-line')
      overlay.append(line)
    }
    return overlay
  }

  function actionCell(row, actions) {
    const target = element('td', undefined, 'actions')
    for (const action of actions) target.append(action)
    row.append(target)
  }

  // نافذة نموذج عامة للإضافة والتعديل (آمنة: لا innerHTML)
  function openForm({ title, fields, submitLabel = 'حفظ', onSubmit }) {
    const dialog = element('dialog', undefined, 'form-dialog')
    const form = element('form')
    form.method = 'dialog'
    form.append(element('h3', title))
    const readers = {}
    for (const field of fields) {
      if (field.choices && field.multiple) {
        const group = element('fieldset', undefined, 'check-group')
        group.append(element('legend', field.label))
        const boxes = []
        for (const choice of field.choices) {
          const item = element('label', undefined, 'check-item')
          const box = element('input')
          box.type = 'checkbox'
          box.value = choice.value
          box.checked = (field.value || []).includes(choice.value)
          item.append(box, element('span', choice.label))
          group.append(item)
          boxes.push(box)
        }
        if (!field.choices.length) group.append(element('p', field.emptyText || 'لا توجد خيارات.', 'muted'))
        form.append(group)
        readers[field.name] = () => boxes.filter((box) => box.checked).map((box) => box.value)
        continue
      }
      const label = element('label', field.label)
      let input
      if (field.choices) {
        input = element('select')
        for (const choice of field.choices) {
          const option = element('option', choice.label)
          option.value = choice.value
          input.append(option)
        }
      } else {
        input = element(field.multiline ? 'textarea' : 'input')
        if (field.multiline) {
          input.rows = 4
          input.classList.add('rtl')
        } else input.type = field.type || 'text'
      }
      input.value = field.value ?? ''
      if (field.required) input.required = true
      if (field.maxLength) input.maxLength = field.maxLength
      if (field.min !== undefined) input.min = field.min
      if (field.placeholder) input.placeholder = field.placeholder
      if (field.disabled) input.disabled = true
      label.append(input)
      form.append(label)
      readers[field.name] = () => input.value
    }
    const actions = element('div', undefined, 'dialog-actions')
    const save = element('button', submitLabel, 'button primary')
    save.type = 'submit'
    const cancel = element('button', 'إلغاء', 'button secondary')
    cancel.type = 'button'
    cancel.addEventListener('click', () => closeDialogAnimated(dialog))
    actions.append(save, cancel)
    form.append(actions)
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      save.disabled = true
      try {
        const values = {}
        for (const [name, read] of Object.entries(readers)) values[name] = read()
        await onSubmit(values)
        closeDialogAnimated(dialog)
        await refreshData()
        render()
      } catch (error) {
        showNotice(error.message, true)
      } finally {
        save.disabled = false
      }
    })
    dialog.addEventListener('close', () => dialog.remove())
    dialog.append(form)
    document.body.append(dialog)
    dialog.showModal()
  }

  function openConfirm({ title, message, confirmLabel = 'تأكيد', danger = false, onConfirm }) {
    const dialog = element('dialog', undefined, 'confirm-dialog')
    const form = element('form')
    form.method = 'dialog'
    form.append(element('h3', title), element('p', message))
    const actions = element('div', undefined, 'dialog-actions')
    const cancel = element('button', 'إلغاء', 'button secondary')
    cancel.type = 'button'
    cancel.addEventListener('click', () => closeDialogAnimated(dialog))
    const confirm = element('button', confirmLabel, `button ${danger ? 'danger' : 'primary'}`)
    confirm.type = 'submit'
    actions.append(confirm, cancel)
    form.append(actions)
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      confirm.disabled = true
      try {
        await onConfirm()
        closeDialogAnimated(dialog)
        await refreshData()
        render()
      } catch (error) {
        showNotice(error.message, true)
        confirm.disabled = false
      }
    })
    dialog.addEventListener('close', () => dialog.remove())
    dialog.append(form)
    document.body.append(dialog)
    dialog.showModal()
  }

  function splitList(value) {
    return String(value ?? '').split(/[,،\n]/).map((item) => item.trim()).filter(Boolean)
  }

  function animateCountUp(node, target) {
    const finalValue = Number(target) || 0
    if (prefersReducedMotion()) {
      node.textContent = String(finalValue)
      return
    }
    const duration = 520
    const startedAt = performance.now()
    function tick(now) {
      const progress = Math.min(1, (now - startedAt) / duration)
      const eased = 1 - (1 - progress) ** 3
      node.textContent = String(Math.round(finalValue * eased))
      if (progress < 1) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }

  function renderSummary() {
    const items = [
      ['طلبات معلّقة', currentData.requests.filter((item) => item.status === 'pending').length, 'requests'],
      ['اشتراكات', currentData.subscriptions.length, 'subscriptions'],
      ['أساتذة بانتظار الاعتماد', currentData.teachers.filter((item) => !item.active).length, 'teachers'],
      ['بلاغات مفتوحة', currentData.reports.filter((item) => !item.resolvedAt).length, 'moderation'],
      ['منشورات', currentData.posts.length, 'moderation'],
      ['علامات منشورة', currentData.marks.length, 'marks'],
    ]
    summary.replaceChildren(...items.map(([label, count, target]) => {
      const card = element('button', undefined, 'summary-card')
      card.type = 'button'
      card.addEventListener('click', () => {
        activeView = target
        syncNavigation()
        render()
      })
      const strong = element('strong', '0')
      card.append(strong, element('span', label))
      animateCountUp(strong, count)
      return card
    }))
  }

  function renderRequests() {
    const rows = currentData.requests.map((item) => {
      const row = element('tr')
      cell(row, item.name)
      cell(row, item.email)
      cell(row, item.phone)
      cell(row, item.gradeTitle || item.grade)
      cell(row, item.status)
      const actions = []
      if (item.status === 'pending') {
        actions.push(button('قبول', async () => {
          const result = await api('/api/admin/requests', {
            method: 'POST',
            body: { id: item.id, status: 'approved' },
          })
          if (result.code) showNotice(`رمز الطالب (انسخه الآن): ${result.code}`)
        }, 'primary'))
        actions.push(button('رفض', () => api('/api/admin/requests', {
          method: 'POST',
          body: { id: item.id, status: 'rejected' },
        }), 'danger'))
      }
      actions.push(button('حذف', async () => {
        openConfirm({
          title: 'حذف طلب التسجيل',
          message: 'سيُحذف الطلب نهائياً ولا يمكن التراجع عن هذا الإجراء.',
          confirmLabel: 'حذف الطلب',
          danger: true,
          onConfirm: () => api(`/api/admin/requests/${encodeURIComponent(item.id)}`, { method: 'DELETE' }),
        })
      }, 'danger'))
      if (isAdmin()) actionCell(row, actions)
      return row
    })
    view.append(table(isAdmin()
      ? ['الاسم', 'البريد', 'الهاتف', 'المرحلة', 'الحالة', 'إجراءات']
      : ['الاسم', 'البريد', 'الهاتف', 'المرحلة', 'الحالة'], rows))
  }

  function renderSubscriptions() {
    if (isAdmin()) {
      const createForm = element('form', undefined, 'form-row')
      const studentName = element('input')
      studentName.placeholder = 'اسم الطالب'
      studentName.required = true
      studentName.maxLength = 100
      studentName.setAttribute('aria-label', 'اسم الطالب')
      const email = element('input')
      email.type = 'email'
      email.placeholder = 'البريد الإلكتروني'
      email.required = true
      email.setAttribute('aria-label', 'البريد الإلكتروني')
      const grade = element('input')
      grade.placeholder = 'المرحلة'
      grade.required = true
      grade.maxLength = 100
      grade.setAttribute('aria-label', 'المرحلة')
      const create = element('button', 'إنشاء اشتراك', 'button primary')
      create.type = 'submit'
      createForm.append(studentName, email, grade, create)
      createForm.addEventListener('submit', async (event) => {
        event.preventDefault()
        create.disabled = true
        try {
          const result = await api('/api/admin/codes', {
            method: 'POST',
            body: {
              studentName: studentName.value,
              email: email.value,
              grade: grade.value,
            },
          })
          await refreshData()
          render()
          showNotice(`رمز الطالب (انسخه الآن): ${result.code}`)
        } catch (error) {
          showNotice(error.message, true)
        } finally {
          create.disabled = false
        }
      })
      view.append(createForm)
    }
    const rows = currentData.subscriptions.map((item) => {
      const row = element('tr')
      cell(row, item.studentName)
      cell(row, item.email)
      cell(row, item.grade)
      cell(row, item.active === false ? 'متوقف' : 'نشط')
      const actions = isAdmin() ? [
        button(item.active === false ? 'تفعيل' : 'إيقاف', () => api(
          `/api/admin/codes/${encodeURIComponent(item.id)}`,
          { method: 'PATCH', body: { action: 'toggle' } },
        )),
        button('تعديل', async () => openForm({
          title: 'تعديل الاشتراك',
          fields: [
            { name: 'studentName', label: 'اسم الطالب', value: item.studentName, required: true, maxLength: 100 },
            { name: 'email', label: 'البريد الإلكتروني', type: 'email', value: item.email, required: true },
            { name: 'grade', label: 'المرحلة', value: item.grade, required: true, maxLength: 100 },
          ],
          onSubmit: (values) => api(`/api/admin/codes/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: values }),
        })),
        button('إصدار رمز جديد', async () => {
          openConfirm({
            title: 'إصدار رمز اشتراك جديد',
            message: 'سيتم إبطال الرمز السابق وجميع جلسات هذا الاشتراك.',
            confirmLabel: 'إصدار الرمز',
            danger: true,
            onConfirm: async () => {
              const result = await api(`/api/admin/codes/${encodeURIComponent(item.id)}`, {
                method: 'PATCH',
                body: { action: 'reissue' },
              })
              showNotice(`الرمز الجديد (انسخه الآن): ${result.code}`)
            },
          })
        }, 'primary'),
        button('حذف', async () => {
          openConfirm({
            title: 'حذف الاشتراك',
            message: 'سيُحذف الاشتراك نهائياً ويُلغى وصول الطالب المرتبط به.',
            confirmLabel: 'حذف الاشتراك',
            danger: true,
            onConfirm: () => api(`/api/admin/codes/${encodeURIComponent(item.id)}`, { method: 'DELETE' }),
          })
        }, 'danger'),
      ] : []
      if (isAdmin()) actionCell(row, actions)
      return row
    })
    view.append(table(isAdmin()
      ? ['الطالب', 'البريد', 'المرحلة', 'الحالة', 'إجراءات']
      : ['الطالب', 'البريد', 'المرحلة', 'الحالة'], rows))
  }

  function teacherFields(teacher = {}) {
    return [
      { name: 'displayName', label: 'اسم الأستاذ', value: teacher.displayName, required: true, maxLength: 100 },
      { name: 'email', label: 'البريد (حساب Google)', type: 'email', value: teacher.email, required: true, maxLength: 200, disabled: Boolean(teacher.uid) },
      { name: 'specialty', label: 'التخصص', value: teacher.specialty, maxLength: 100 },
      { name: 'title', label: 'المسمى الوظيفي', value: teacher.title, maxLength: 100 },
      { name: 'subjects', label: 'المواد (افصل بينها بفاصلة)', value: (teacher.subjects || []).join('، '), multiline: true },
    ]
  }

  function renderTeachers() {
    const toolbar = element('div', undefined, 'toolbar')
    const add = element('button', '＋ إضافة أستاذ', 'button primary')
    add.type = 'button'
    add.addEventListener('click', () => openForm({
      title: 'إضافة أستاذ',
      fields: teacherFields(),
      submitLabel: 'إضافة',
      onSubmit: async (values) => {
        await api('/api/admin/teachers', {
          method: 'POST',
          body: { ...values, subjects: splitList(values.subjects) },
        })
        showNotice('تمت إضافة الأستاذ. يدخل بحساب Google بنفس البريد ويُفعَّل تلقائياً.')
      },
    }))
    toolbar.append(add)
    view.append(toolbar)
    const rows = currentData.teachers.map((teacher) => {
      const row = element('tr')
      cell(row, teacher.displayName)
      cell(row, teacher.email)
      cell(row, [teacher.specialty, ...(teacher.subjects || [])].filter(Boolean).join('، '))
      cell(row, teacher.invited ? 'مُضاف (لم يسجّل دخوله بعد)' : teacher.active ? 'معتمد' : 'بانتظار الاعتماد')
      const path = `/api/admin/teachers/${encodeURIComponent(teacher.uid)}`
      actionCell(row, [
        button(teacher.active ? 'إيقاف' : 'اعتماد', () => api(path, { method: 'PATCH', body: { active: !teacher.active } }), teacher.active ? 'danger' : 'primary'),
        button('تعديل', async () => openForm({
          title: 'تعديل بيانات الأستاذ',
          fields: teacherFields(teacher),
          onSubmit: async (values) => {
            await api(path, {
              method: 'PATCH',
              body: { displayName: values.displayName, specialty: values.specialty, title: values.title, subjects: splitList(values.subjects) },
            })
          },
        })),
        button('حذف', async () => {
          openConfirm({
            title: 'حذف حساب الأستاذ',
            message: 'سيتم حذف ملف الأستاذ وإنهاء جلساته النشطة.',
            confirmLabel: 'حذف الأستاذ',
            danger: true,
            onConfirm: () => api(path, { method: 'DELETE' }),
          })
        }, 'danger'),
      ])
      return row
    })
    view.append(table(['الأستاذ', 'البريد', 'التخصص والمواد', 'الحالة', 'إجراءات'], rows))
  }

  function renderAnnouncements() {
    if (isAdmin()) {
      const form = element('form')
      const label = element('label', 'نص الإعلان')
      label.htmlFor = 'announcement-text'
      const input = element('textarea')
      input.id = 'announcement-text'
      input.rows = 3
      input.maxLength = 2000
      input.required = true
      input.classList.add('rtl')
      const submit = element('button', 'نشر الإعلان', 'button primary')
      submit.type = 'submit'
      form.append(label, input, submit)
      form.addEventListener('submit', async (event) => {
        event.preventDefault()
        submit.disabled = true
        try {
          await api('/api/admin/announcements', {
            method: 'POST',
            body: { action: 'publish', text: input.value },
          })
          input.value = ''
          await refreshData()
          render()
          showNotice('تم نشر الإعلان.')
        } catch (error) {
          showNotice(error.message, true)
        } finally {
          submit.disabled = false
        }
      })
      view.append(form)
    }
    const archivedCount = currentData.announcements.filter((item) => item.archivedAt).length
    const announcementToolbar = element('div', undefined, 'toolbar')
    const announcementPicker = element('select')
    announcementPicker.setAttribute('aria-label', 'تصفية الإعلانات')
    for (const [value, label] of [
      ['all', `كل الإعلانات (${currentData.announcements.length})`],
      ['published', `المنشورة (${currentData.announcements.length - archivedCount})`],
      ['archived', `المؤرشفة (${archivedCount})`],
    ]) {
      const option = element('option', label)
      option.value = value
      announcementPicker.append(option)
    }
    announcementPicker.value = announcementFilter
    announcementPicker.addEventListener('change', () => {
      announcementFilter = announcementPicker.value
      render()
    })
    announcementToolbar.append(announcementPicker)
    view.append(announcementToolbar)
    const visibleAnnouncements = currentData.announcements.filter((item) =>
      announcementFilter === 'all' || (announcementFilter === 'archived') === Boolean(item.archivedAt))
    const rows = visibleAnnouncements.map((item) => {
      const row = element('tr')
      cell(row, item.text)
      cell(row, new Date(item.createdAt).toLocaleString('ar'))
      cell(row, item.archivedAt ? 'مؤرشف' : 'منشور')
      const announcementActions = [
        button('تعديل', async () => openForm({
          title: 'تعديل الإعلان',
          fields: [{ name: 'text', label: 'نص الإعلان', value: item.text, multiline: true, required: true, maxLength: 2000 }],
          onSubmit: (values) => api('/api/admin/announcements', { method: 'POST', body: { action: 'edit', id: item.id, text: values.text } }),
        })),
        button('حذف', async () => {
          openConfirm({
            title: 'حذف الإعلان',
            message: 'سيُحذف الإعلان ونهائياً من لوحة الطلاب والإشعارات.',
            confirmLabel: 'حذف الإعلان',
            danger: true,
            onConfirm: () => api('/api/admin/announcements', { method: 'POST', body: { action: 'delete', id: item.id } }),
          })
        }, 'danger'),
      ]
      if (!item.archivedAt) announcementActions.unshift(button('أرشفة', () => api(
        '/api/admin/announcements',
        { method: 'POST', body: { action: 'archive', id: item.id } },
      )))
      if (isAdmin()) actionCell(row, announcementActions)
      return row
    })
    view.append(table(isAdmin()
      ? ['الإعلان', 'التاريخ', 'الحالة', 'إجراء']
      : ['الإعلان', 'التاريخ', 'الحالة'], rows))
  }

  function renderModeration() {
    const reportsHeading = element('h3', 'البلاغات')
    view.append(reportsHeading)
    const openReports = currentData.reports.filter((report) => !report.resolvedAt).length
    const moderationToolbar = element('div', undefined, 'toolbar')
    const reportPicker = element('select')
    reportPicker.setAttribute('aria-label', 'تصفية البلاغات')
    for (const [value, label] of [
      ['open', `المفتوحة (${openReports})`],
      ['all', `كل البلاغات (${currentData.reports.length})`],
    ]) {
      const option = element('option', label)
      option.value = value
      reportPicker.append(option)
    }
    reportPicker.value = reportFilter
    reportPicker.addEventListener('change', () => {
      reportFilter = reportPicker.value
      render()
    })
    moderationToolbar.append(reportPicker)
    view.append(moderationToolbar)
    const reports = currentData.reports.filter((report) => reportFilter === 'all' || !report.resolvedAt).map((report) => {
      const row = element('tr')
      cell(row, report.reason || report.text)
      cell(row, report.status || (report.resolvedAt ? 'مغلق' : 'مفتوح'))
      cell(row, report.createdAt ? new Date(report.createdAt).toLocaleString('ar') : '—')
      if (isAdmin()) actionCell(row, report.resolvedAt ? [] : [
        button('إخفاء المنشور', () => api(`/api/admin/reports/${encodeURIComponent(report.id)}`, {
          method: 'POST', body: { action: 'hide' },
        }), 'danger'),
        button('إغلاق البلاغ', () => api(`/api/admin/reports/${encodeURIComponent(report.id)}`, {
          method: 'POST', body: { action: 'resolve' },
        })),
      ])
      return row
    })
    view.append(table(isAdmin()
      ? ['البلاغ', 'الحالة', 'التاريخ', 'إجراءات']
      : ['البلاغ', 'الحالة', 'التاريخ'], reports))
    view.append(element('h3', 'المنشورات'))
    const hiddenPosts = currentData.posts.filter((post) => post.hiddenAt).length
    const postToolbar = element('div', undefined, 'toolbar')
    const postPicker = element('select')
    postPicker.setAttribute('aria-label', 'تصفية المنشورات')
    for (const [value, label] of [
      ['all', `كل المنشورات (${currentData.posts.length})`],
      ['visible', `الظاهرة (${currentData.posts.length - hiddenPosts})`],
      ['hidden', `المخفية (${hiddenPosts})`],
    ]) {
      const option = element('option', label)
      option.value = value
      postPicker.append(option)
    }
    postPicker.value = postFilter
    postPicker.addEventListener('change', () => {
      postFilter = postPicker.value
      render()
    })
    postToolbar.append(postPicker)
    view.append(postToolbar)
    const posts = currentData.posts.filter((post) =>
      postFilter === 'all' || (postFilter === 'hidden') === Boolean(post.hiddenAt)).map((post) => {
      const row = element('tr')
      cell(row, post.text)
      cell(row, post.authorName || post.studentName)
      cell(row, post.hiddenAt ? 'مخفي' : 'ظاهر')
      if (isAdmin()) actionCell(row, post.hiddenAt ? [] : [button('إخفاء', () => api(
        `/api/admin/posts/${encodeURIComponent(post.id)}`,
        { method: 'POST' },
      ), 'danger')])
      return row
    })
    view.append(table(isAdmin()
      ? ['المحتوى', 'الكاتب', 'الحالة', 'إجراء']
      : ['المحتوى', 'الكاتب', 'الحالة'], posts))
  }

  // ===== محتوى التطبيق: واجهة تفاعلية بدل محرر JSON =====
  let contentSection = 'grades'
  let scheduleGradeId = null
  let scheduleDayFilter = ''
  let announcementFilter = 'all'
  let reportFilter = 'open'
  let postFilter = 'all'
  const weekDays = ['السبت', 'الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة']

  // يجلب أحدث نسخة من الكتالوج قبل التعديل حتى لا نمسح تعديلات الأساتذة أو مدير آخر
  async function changeCatalog(mutate, message) {
    const fresh = await api('/api/admin/data')
    const catalog = structuredClone(fresh.catalog)
    if (!catalog.settings || typeof catalog.settings !== 'object') catalog.settings = {}
    mutate(catalog)
    await api('/api/admin/catalog', { method: 'PUT', body: catalog })
    if (message) showNotice(message)
  }

  function choicesOf(values) {
    return values.map((value) => ({ value, label: value }))
  }

  function teacherNames(extra = []) {
    const names = (currentData.teachers || []).map((teacher) => teacher.displayName).filter(Boolean)
    return [...new Set([...names, ...extra])]
  }

  function timeToText(value) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''))
    if (!match) return ''
    const hour = Number(match[1])
    return `${hour % 12 || 12}:${match[2]} ${hour >= 12 ? 'م' : 'ص'}`
  }

  function textToTime(text) {
    const match = /^(\d{1,2}):(\d{2})\s*([صم])$/.exec(String(text || '').trim())
    if (!match) return ''
    const hour = (Number(match[1]) % 12) + (match[3] === 'م' ? 12 : 0)
    return `${String(hour).padStart(2, '0')}:${match[2]}`
  }

  function slotMinutes(slot) {
    const time = textToTime(slot.time)
    return time ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) : 0
  }

  function sameSlot(a, b) {
    return a.subject === b.subject && a.day === b.day && a.time === b.time && (a.teacher || '') === (b.teacher || '')
  }

  function nextGradeId(grades) {
    const next = Math.max(0, ...grades.map((grade) => grade.id)) + 1
    if (next <= 20) return next
    for (let id = 1; id <= 20; id += 1) if (!grades.some((grade) => grade.id === id)) return id
    throw new Error('وصلت للحد الأقصى من الصفوف (20 صفاً).')
  }

  function newSubjectId(subjects) {
    let id
    do id = `s${Math.random().toString(36).slice(2, 8)}`
    while (subjects.some((subject) => subject.id === id))
    return id
  }

  function sectionHeading(title, ...actions) {
    const head = element('div', undefined, 'view-heading')
    head.append(element('h3', title))
    const box = element('div', undefined, 'heading-actions')
    box.append(...actions)
    head.append(box)
    return head
  }

  function primaryButton(label, onClick) {
    const node = element('button', label, 'button primary')
    node.type = 'button'
    node.addEventListener('click', onClick)
    return node
  }

  function renderCatalog() {
    const sections = [
      ['grades', 'الصفوف والمواد'],
      ['schedule', 'جدول الحصص'],
      ['news', 'الأخبار'],
      ['tips', 'النصائح'],
      ['settings', 'بيانات المركز'],
      ['advanced', 'متقدم (JSON)'],
    ]
    const nav = element('div', undefined, 'toolbar')
    for (const [key, label] of sections) {
      const node = element('button', label, `button small ${contentSection === key ? 'primary' : 'secondary'}`)
      node.type = 'button'
      node.addEventListener('click', () => {
        contentSection = key
        render()
      })
      nav.append(node)
    }
    view.append(nav)
    const renderers = {
      grades: renderGradesSection,
      schedule: renderScheduleSection,
      news: renderNewsSection,
      tips: renderTipsSection,
      settings: renderSettingsSection,
      advanced: renderCatalogJson,
    }
    renderers[contentSection]()
  }

  // ---------- الصفوف والمواد ----------
  function gradeFields(grade = {}) {
    const stages = new Set(['المرحلة الإعدادية', 'المرحلة الثانوية'])
    for (const item of currentData.catalog.grades) stages.add(item.stage)
    if (grade.stage) stages.add(grade.stage)
    return [
      { name: 'name', label: 'الاسم المختصر (يظهر في القوائم)', value: grade.name, required: true, maxLength: 100 },
      { name: 'title', label: 'العنوان الكامل', value: grade.title, required: true, maxLength: 100 },
      { name: 'stage', label: 'المرحلة', choices: choicesOf([...stages]), value: grade.stage ?? 'المرحلة الإعدادية' },
    ]
  }

  function subjectFields(subject = {}) {
    const current = subject.teachers || []
    return [
      { name: 'name', label: 'اسم المادة', value: subject.name, required: true, maxLength: 100 },
      { name: 'price', label: 'السعر', type: 'number', min: 0, value: subject.price ?? 0, required: true },
      { name: 'currency', label: 'العملة', value: subject.currency ?? '$', maxLength: 8 },
      {
        name: 'teachers',
        label: 'أساتذة المادة',
        multiple: true,
        choices: choicesOf(teacherNames(current)),
        value: current,
        emptyText: 'لا يوجد أساتذة بعد. أضفهم من قسم «الأساتذة» ثم ارجع هنا.',
      },
    ]
  }

  function renderGradesSection() {
    const grades = currentData.catalog.grades
    view.append(sectionHeading('صفوف المركز ومواده', primaryButton('＋ إضافة صف', () => openForm({
      title: 'إضافة صف',
      fields: gradeFields(),
      submitLabel: 'إضافة',
      onSubmit: (values) => changeCatalog((draft) => {
        draft.grades.push({
          id: nextGradeId(draft.grades),
          name: values.name.trim(),
          title: values.title.trim(),
          stage: values.stage,
          subjects: [],
        })
      }, 'تمت إضافة الصف. أضف له المواد من زر «إضافة مادة».'),
    }))))
    if (!grades.length) {
      view.append(element('p', 'لا توجد صفوف بعد. ابدأ بإضافة صف.', 'empty'))
      return
    }
    grades.forEach((grade, index) => view.append(gradeCard(grade, index, grades.length)))
  }

  function gradeCard(grade, index, total) {
    const card = element('section', undefined, 'content-card')
    const move = (direction) => () => changeCatalog((draft) => {
      const from = draft.grades.findIndex((item) => item.id === grade.id)
      const to = from + direction
      if (from < 0 || to < 0 || to >= draft.grades.length) return
      ;[draft.grades[from], draft.grades[to]] = [draft.grades[to], draft.grades[from]]
    })
    const up = button('↑', move(-1))
    up.title = 'تحريك الصف للأعلى'
    up.disabled = index === 0
    const down = button('↓', move(1))
    down.title = 'تحريك الصف للأسفل'
    down.disabled = index === total - 1
    card.append(sectionHeading(
      `${grade.title} — ${grade.stage}`,
      up,
      down,
      button('تعديل الصف', async () => openForm({
        title: 'تعديل الصف',
        fields: gradeFields(grade),
        onSubmit: (values) => changeCatalog((draft) => {
          const target = draft.grades.find((item) => item.id === grade.id)
          if (!target) throw new Error('الصف لم يعد موجوداً. حدّث الصفحة.')
          Object.assign(target, { name: values.name.trim(), title: values.title.trim(), stage: values.stage })
        }, 'تم تعديل الصف.'),
      })),
      button('حذف الصف', async () => openConfirm({
        title: `حذف ${grade.title}`,
        message: 'سيختفي الصف مع كل مواده وجدول حصصه من التطبيق، وقد تتأثر بيانات الطلاب المسجلين فيه. هل أنت متأكد؟',
        confirmLabel: 'حذف الصف',
        danger: true,
        onConfirm: () => changeCatalog((draft) => {
          draft.grades = draft.grades.filter((item) => item.id !== grade.id)
        }, 'تم حذف الصف.'),
      }), 'danger'),
    ))
    const addSubject = primaryButton('＋ إضافة مادة', () => openForm({
      title: `إضافة مادة إلى ${grade.title}`,
      fields: subjectFields(),
      submitLabel: 'إضافة',
      onSubmit: (values) => changeCatalog((draft) => {
        const target = draft.grades.find((item) => item.id === grade.id)
        if (!target) throw new Error('الصف لم يعد موجوداً. حدّث الصفحة.')
        if (!(Number(values.price) >= 0)) throw new Error('السعر غير صالح.')
        target.subjects.push({
          id: newSubjectId(target.subjects),
          name: values.name.trim(),
          teachers: values.teachers,
          price: Number(values.price),
          currency: values.currency.trim(),
        })
      }, 'تمت إضافة المادة.'),
    }))
    addSubject.classList.add('small')
    const toolbar = element('div', undefined, 'toolbar')
    toolbar.append(addSubject)
    card.append(toolbar)
    const rows = grade.subjects.map((subject) => {
      const row = element('tr')
      cell(row, subject.name)
      cell(row, `${subject.price} ${subject.currency || ''}`.trim())
      cell(row, (subject.teachers || []).join('، '))
      actionCell(row, [
        button('تعديل', async () => openForm({
          title: `تعديل ${subject.name}`,
          fields: subjectFields(subject),
          onSubmit: (values) => changeCatalog((draft) => {
            const target = draft.grades.find((item) => item.id === grade.id)
            const item = target?.subjects.find((entry) => entry.id === subject.id)
            if (!item) throw new Error('المادة لم تعد موجودة. حدّث الصفحة.')
            if (!(Number(values.price) >= 0)) throw new Error('السعر غير صالح.')
            const newName = values.name.trim()
            // الجدول يربط الحصص باسم المادة، فنحدّثه عند تغيير الاسم
            for (const slot of target.schedule || []) if (slot.subject === item.name) slot.subject = newName
            Object.assign(item, {
              name: newName,
              teachers: values.teachers,
              price: Number(values.price),
              currency: values.currency.trim(),
            })
          }, 'تم تعديل المادة.'),
        })),
        button('حذف', async () => openConfirm({
          title: `حذف ${subject.name}`,
          message: 'ستُحذف المادة وحصصها من جدول هذا الصف. هل أنت متأكد؟',
          confirmLabel: 'حذف المادة',
          danger: true,
          onConfirm: () => changeCatalog((draft) => {
            const target = draft.grades.find((item) => item.id === grade.id)
            if (!target) return
            target.subjects = target.subjects.filter((entry) => entry.id !== subject.id)
            if (target.schedule) target.schedule = target.schedule.filter((slot) => slot.subject !== subject.name)
          }, 'تم حذف المادة.'),
        }), 'danger'),
      ])
      return row
    })
    card.append(table(['المادة', 'السعر', 'الأساتذة', 'إجراءات'], rows))
    return card
  }

  // ---------- جدول الحصص ----------
  function slotFields(grade, slot = {}) {
    const subjectNames = grade.subjects.map((subject) => subject.name)
    if (slot.subject && !subjectNames.includes(slot.subject)) subjectNames.push(slot.subject)
    const currentTime = textToTime(slot.time)
    return [
      { name: 'subject', label: 'المادة', choices: choicesOf(subjectNames), value: slot.subject ?? subjectNames[0] },
      { name: 'day', label: 'اليوم', choices: choicesOf(weekDays), value: slot.day ?? weekDays[0] },
      {
        name: 'time',
        label: slot.time && !currentTime ? `الوقت (الحالي: ${slot.time} — اتركه فارغاً للإبقاء عليه)` : 'الوقت',
        type: 'time',
        value: currentTime,
        required: !slot.time,
      },
      {
        name: 'teacher',
        label: 'الأستاذ',
        choices: [{ value: '', label: '— بدون —' }, ...choicesOf(teacherNames(slot.teacher ? [slot.teacher] : []))],
        value: slot.teacher ?? '',
      },
    ]
  }

  function slotFromValues(values, previous) {
    const time = values.time ? timeToText(values.time) : previous?.time
    if (!values.subject) throw new Error('أضف مادة للصف أولاً من قسم «الصفوف والمواد».')
    if (!time) throw new Error('اختر وقت الحصة.')
    return { subject: values.subject, day: values.day, time, teacher: values.teacher }
  }

  function renderScheduleSection() {
    const grades = currentData.catalog.grades
    if (!grades.length) {
      view.append(element('p', 'أضف صفاً أولاً من قسم «الصفوف والمواد».', 'empty'))
      return
    }
    if (!grades.some((grade) => grade.id === scheduleGradeId)) scheduleGradeId = grades[0].id
    const grade = grades.find((item) => item.id === scheduleGradeId)
    const toolbar = element('div', undefined, 'toolbar')
    const picker = element('select')
    picker.setAttribute('aria-label', 'اختيار الصف')
    for (const item of grades) {
      const option = element('option', item.title)
      option.value = String(item.id)
      picker.append(option)
    }
    picker.value = String(grade.id)
    picker.addEventListener('change', () => {
      scheduleGradeId = Number(picker.value)
      render()
    })
    const dayPicker = element('select')
    dayPicker.setAttribute('aria-label', 'تصفية حسب اليوم')
    const allDays = element('option', 'كل الأيام')
    allDays.value = ''
    dayPicker.append(allDays)
    for (const day of weekDays) {
      const option = element('option', day)
      option.value = day
      dayPicker.append(option)
    }
    dayPicker.value = scheduleDayFilter
    dayPicker.addEventListener('change', () => {
      scheduleDayFilter = dayPicker.value
      render()
    })
    toolbar.append(picker, dayPicker, primaryButton('＋ إضافة حصة', () => openForm({
      title: `إضافة حصة — ${grade.title}`,
      fields: slotFields(grade),
      submitLabel: 'إضافة',
      onSubmit: (values) => changeCatalog((draft) => {
        const target = draft.grades.find((item) => item.id === grade.id)
        if (!target) throw new Error('الصف لم يعد موجوداً. حدّث الصفحة.')
        target.schedule = [...(target.schedule || []), slotFromValues(values)]
      }, 'تمت إضافة الحصة.'),
    })))
    view.append(toolbar)
    const slots = [...(grade.schedule || [])].filter((slot) => !scheduleDayFilter || slot.day === scheduleDayFilter).sort((a, b) =>
      weekDays.indexOf(a.day) - weekDays.indexOf(b.day) || slotMinutes(a) - slotMinutes(b))
    const rows = slots.map((slot) => {
      const row = element('tr')
      cell(row, slot.day)
      cell(row, slot.time)
      cell(row, slot.subject)
      cell(row, slot.teacher)
      const locate = (draft) => {
        const target = draft.grades.find((item) => item.id === grade.id)
        const index = (target?.schedule || []).findIndex((entry) => sameSlot(entry, slot))
        if (index < 0) throw new Error('تغيّر الجدول من جهة أخرى. حدّث الصفحة.')
        return { target, index }
      }
      actionCell(row, [
        button('نسخ', async () => openForm({
          title: 'نسخ الحصة (عدّل اليوم أو الوقت ثم احفظ)',
          fields: slotFields(grade, slot),
          submitLabel: 'إضافة نسخة',
          onSubmit: (values) => changeCatalog((draft) => {
            const target = draft.grades.find((item) => item.id === grade.id)
            if (!target) throw new Error('الصف لم يعد موجوداً. حدّث الصفحة.')
            const copy = slotFromValues(values)
            if ((target.schedule || []).some((entry) => sameSlot(entry, copy))) {
              throw new Error('هذه الحصة موجودة مسبقاً بنفس اليوم والوقت.')
            }
            target.schedule = [...(target.schedule || []), copy]
          }, 'تمت إضافة نسخة من الحصة.'),
        })),
        button('تعديل', async () => openForm({
          title: 'تعديل الحصة',
          fields: slotFields(grade, slot),
          onSubmit: (values) => changeCatalog((draft) => {
            const { target, index } = locate(draft)
            target.schedule[index] = slotFromValues(values, slot)
          }, 'تم تعديل الحصة.'),
        })),
        button('حذف', async () => openConfirm({
          title: 'حذف الحصة',
          message: `حذف حصة ${slot.subject} يوم ${slot.day}؟`,
          confirmLabel: 'حذف الحصة',
          danger: true,
          onConfirm: () => changeCatalog((draft) => {
            const { target, index } = locate(draft)
            target.schedule.splice(index, 1)
          }, 'تم حذف الحصة.'),
        }), 'danger'),
      ])
      return row
    })
    view.append(table(['اليوم', 'الوقت', 'المادة', 'الأستاذ', 'إجراءات'], rows))
  }

  // ---------- الأخبار ----------
  function newsFields(item = {}) {
    return [
      { name: 'title', label: 'العنوان', value: item.title, required: true, maxLength: 150 },
      { name: 'summary', label: 'النص', value: item.summary ?? item.description, multiline: true, required: true, maxLength: 1000 },
      { name: 'link', label: 'رابط (اختياري، يبدأ بـ https://)', type: 'url', value: item.link, maxLength: 500 },
    ]
  }

  function cleanNews(values) {
    const link = values.link.trim()
    if (link && !/^https?:\/\//i.test(link)) throw new Error('الرابط يجب أن يبدأ بـ http:// أو https://')
    return { title: values.title.trim(), summary: values.summary.trim(), link }
  }

  function renderNewsSection() {
    const news = currentData.catalog.news || []
    view.append(sectionHeading('أخبار المركز', primaryButton('＋ إضافة خبر', () => openForm({
      title: 'إضافة خبر',
      fields: newsFields(),
      submitLabel: 'نشر',
      onSubmit: (values) => changeCatalog((draft) => {
        draft.news = [{ id: `n${Date.now().toString(36)}`, ...cleanNews(values) }, ...(draft.news || [])]
      }, 'تم نشر الخبر.'),
    }))))
    const rows = news.map((item) => {
      const row = element('tr')
      cell(row, item.title)
      cell(row, item.summary ?? item.description)
      cell(row, item.link)
      actionCell(row, [
        button('تعديل', async () => openForm({
          title: 'تعديل الخبر',
          fields: newsFields(item),
          onSubmit: (values) => changeCatalog((draft) => {
            const target = (draft.news || []).find((entry) => entry.id === item.id)
            if (!target) throw new Error('الخبر لم يعد موجوداً. حدّث الصفحة.')
            Object.assign(target, cleanNews(values))
            delete target.description
          }, 'تم تعديل الخبر.'),
        })),
        button('حذف', async () => openConfirm({
          title: 'حذف الخبر',
          message: `سيُحذف الخبر «${item.title}» من التطبيق.`,
          confirmLabel: 'حذف الخبر',
          danger: true,
          onConfirm: () => changeCatalog((draft) => {
            draft.news = (draft.news || []).filter((entry) => entry.id !== item.id)
          }, 'تم حذف الخبر.'),
        }), 'danger'),
      ])
      return row
    })
    view.append(table(['العنوان', 'النص', 'الرابط', 'إجراءات'], rows))
  }

  // ---------- النصائح ----------
  function normalizeTip(tip) {
    return typeof tip === 'string' ? { text: tip } : { ...(tip.title ? { title: tip.title } : {}), text: tip.text ?? tip.message ?? '' }
  }

  function tipFields(tip = {}) {
    return [
      { name: 'title', label: 'العنوان (اختياري)', value: tip.title, maxLength: 100 },
      { name: 'text', label: 'نص النصيحة', value: tip.text, multiline: true, required: true, maxLength: 1000 },
    ]
  }

  function tipFromValues(values) {
    const title = values.title.trim()
    return { ...(title ? { title } : {}), text: values.text.trim() }
  }

  function renderTipsSection() {
    const tips = (currentData.catalog.settings?.studyTips || []).map(normalizeTip)
    view.append(sectionHeading('النصائح الإرشادية', primaryButton('＋ إضافة نصيحة', () => openForm({
      title: 'إضافة نصيحة',
      fields: tipFields(),
      submitLabel: 'إضافة',
      onSubmit: (values) => changeCatalog((draft) => {
        draft.settings.studyTips = [...(draft.settings.studyTips || []).map(normalizeTip), tipFromValues(values)]
      }, 'تمت إضافة النصيحة.'),
    }))))
    const rows = tips.map((tip) => {
      const row = element('tr')
      cell(row, tip.title)
      cell(row, tip.text)
      const locate = (draft) => {
        const list = (draft.settings.studyTips || []).map(normalizeTip)
        const index = list.findIndex((entry) => entry.text === tip.text && (entry.title || '') === (tip.title || ''))
        if (index < 0) throw new Error('تغيّرت النصائح من جهة أخرى. حدّث الصفحة.')
        return { list, index }
      }
      const tipPosition = tips.indexOf(tip)
      const moveTip = (offset) => changeCatalog((draft) => {
        const { list, index } = locate(draft)
        const target = index + offset
        if (target < 0 || target >= list.length) return
        ;[list[index], list[target]] = [list[target], list[index]]
        draft.settings.studyTips = list
      }, 'تم تغيير ترتيب النصيحة.')
      actionCell(row, [
        ...(tipPosition > 0 ? [button('▲ أعلى', () => moveTip(-1))] : []),
        ...(tipPosition < tips.length - 1 ? [button('▼ أسفل', () => moveTip(1))] : []),
        button('تعديل', async () => openForm({
          title: 'تعديل النصيحة',
          fields: tipFields(tip),
          onSubmit: (values) => changeCatalog((draft) => {
            const { list, index } = locate(draft)
            list[index] = tipFromValues(values)
            draft.settings.studyTips = list
          }, 'تم تعديل النصيحة.'),
        })),
        button('حذف', async () => openConfirm({
          title: 'حذف النصيحة',
          message: 'ستُحذف هذه النصيحة من التطبيق.',
          confirmLabel: 'حذف النصيحة',
          danger: true,
          onConfirm: () => changeCatalog((draft) => {
            const { list, index } = locate(draft)
            list.splice(index, 1)
            draft.settings.studyTips = list
          }, 'تم حذف النصيحة.'),
        }), 'danger'),
      ])
      return row
    })
    view.append(table(['العنوان', 'النصيحة', 'إجراءات'], rows))
  }

  // ---------- بيانات المركز ----------
  const settingsCount = (name) => ({ name, type: 'number', min: 0, required: true })

  function streakSettingsGroup() {
    return {
      title: 'الستريك (التحدّي)',
      fields: [
        { ...settingsCount('streakAttendanceTargetDays'), label: 'أيام الحضور المطلوبة' },
        { ...settingsCount('streakStudyTargetCount'), label: 'عدد مرات المذاكرة المطلوبة' },
        { ...settingsCount('streakRewardSYP'), label: 'مكافأة الستريك (ل.س)' },
      ],
    }
  }

  function appendSettingsCard(parent, group, settings) {
    const card = element('section', undefined, 'content-card')
    const withValues = group.fields.map((field) => ({
      ...field,
      value: field.boolean ? String(settings[field.name] !== false) : settings[field.name],
    }))
    card.append(sectionHeading(group.title, button('تعديل', async () => openForm({
      title: `تعديل: ${group.title}`,
      fields: withValues,
      onSubmit: (values) => changeCatalog((draft) => {
        for (const field of group.fields) {
          const raw = values[field.name]
          if (field.boolean) draft.settings[field.name] = raw === 'true'
          else if (field.type === 'number') {
            if (!Number.isInteger(Number(raw)) || Number(raw) < 0) throw new Error(`قيمة «${field.label}» غير صالحة.`)
            draft.settings[field.name] = Number(raw)
          } else draft.settings[field.name] = raw.trim()
        }
      }, 'تم حفظ الإعدادات.'),
    }))))
    for (const field of withValues) {
      const shown = field.boolean
        ? (field.value === 'true' ? 'مفتوح' : 'مغلق')
        : field.value
      card.append(element('p', `${field.label}: ${shown || '—'}`))
    }
    parent.append(card)
  }

  function renderSettingsSection() {
    const settings = currentData.catalog.settings || {}
    const groups = [
      {
        title: 'الواجهة الرئيسية',
        fields: [
          { name: 'centerName', label: 'اسم المركز', maxLength: 100 },
          { name: 'tagline', label: 'الشعار النصي', maxLength: 200 },
          { name: 'homeTitle', label: 'عنوان الصفحة الرئيسية', maxLength: 200 },
          { name: 'homeSubtitle', label: 'النص تحت العنوان', multiline: true, maxLength: 500 },
        ],
      },
      {
        title: 'التواصل',
        fields: [
          { name: 'contactText', label: 'عبارة «تحتاج مساعدة؟»', maxLength: 200 },
          { name: 'contactPhone', label: 'رقم الهاتف', maxLength: 40 },
          { name: 'contactTelegram', label: 'رابط أو معرّف تيليغرام', maxLength: 200 },
        ],
      },
      {
        title: 'التسجيل',
        fields: [{
          name: 'registrationOpen',
          label: 'استقبال طلبات تسجيل جديدة',
          choices: [{ value: 'true', label: 'مفتوح' }, { value: 'false', label: 'مغلق' }],
          boolean: true,
        }],
      },
      streakSettingsGroup(),
    ]
    for (const group of groups) appendSettingsCard(view, group, settings)
  }

  // ---------- متقدم: محرر JSON الأصلي ----------
  function renderCatalogJson() {
    const form = element('form')
    const label = element('label', 'بيانات الكتالوج بصيغة JSON')
    label.htmlFor = 'catalog-json'
    const editor = element('textarea')
    editor.id = 'catalog-json'
    editor.value = JSON.stringify(currentData.catalog, null, 2)
    editor.autocomplete = 'off'
    const save = element('button', 'حفظ الكتالوج', 'button primary')
    save.type = 'submit'
    form.append(label, editor, save)
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      save.disabled = true
      try {
        const catalog = JSON.parse(editor.value)
        await api('/api/admin/catalog', { method: 'PUT', body: catalog })
        await refreshData()
        render()
        showNotice('تم حفظ الكتالوج.')
      } catch (error) {
        showNotice(error instanceof SyntaxError ? 'صيغة JSON غير صحيحة.' : error.message, true)
      } finally {
        save.disabled = false
      }
    })
    view.append(form)
  }

  let rewardsAdvancedOpen = false

  async function renderRewards() {
    const now = new Date()
    if (currentRole === 'teacher') {
      try {
        const result = await api('/api/admin/rewards/review')
        if (activeView !== 'rewards') return
        const rows = result.items.map((submission) => {
          const row = element('tr')
          cell(row, submission.studentName)
          cell(row, submission.assignmentTitle)
          cell(row, submission.subject)
          cell(row, submission.text)
          actionCell(row, [
            button('اعتماد', () => api('/api/admin/rewards', {
              method: 'POST',
              body: { action: 'review-homework', submissionId: submission.id, decision: 'approve' },
            }), 'primary'),
            button('رفض', async () => {
              const reason = window.prompt('سبب رفض التسليم (إلزامي):')
              if (reason?.trim()) await api('/api/admin/rewards', {
                method: 'POST',
                body: { action: 'review-homework', submissionId: submission.id, decision: 'reject', reason },
              })
            }, 'danger'),
          ])
          return row
        })
        view.append(table(['الطالب', 'الواجب', 'المادة', 'التسليم', 'إجراء'], rows))
      } catch (error) {
        showNotice(error.message, true)
      }
      return
    }
    appendSettingsCard(view, streakSettingsGroup(), currentData.catalog.settings || {})
    const advancedStart = element('div', undefined, 'rewards-advanced-start')
    const advancedToggle = element('button', undefined, 'button secondary')
    advancedToggle.type = 'button'
    const syncAdvanced = () => {
      view.classList.toggle('rewards-advanced-open', rewardsAdvancedOpen)
      advancedToggle.textContent = rewardsAdvancedOpen
        ? 'إخفاء الخيارات المتقدمة'
        : 'خيارات متقدمة: المكافآت الشهرية والرصيد'
      advancedToggle.setAttribute('aria-expanded', String(rewardsAdvancedOpen))
    }
    advancedToggle.addEventListener('click', () => {
      rewardsAdvancedOpen = !rewardsAdvancedOpen
      syncAdvanced()
    })
    syncAdvanced()
    advancedStart.append(advancedToggle)
    view.append(advancedStart)
    const rewards = currentData.rewards || {}
    const settings = rewards.settings || {}
    const cash = settings.cash || {}
    const points = settings.points || {}
    const grades = currentData.catalog.grades || []
    const subscriptions = currentData.subscriptions.filter((item) => item.active !== false)
    const form = element('form')
    form.append(element('h3', 'إعدادات احتساب الشهر'))
    form.append(element('p', 'توزيع مبالغ المكافأة النقدية يجب ألا يتجاوز 1,500 ل.س. تُحفظ النقاط في محفظة منفصلة ولا تتحول إلى نقد.', 'muted'))
    const inputs = {}
    const ruleFields = [
      ['attendance', 'الحضور', cash.attendance, points.attendance],
      ['homework', 'الواجبات', cash.homework, points.homework],
      ['results', 'النتائج', cash.results, points.results],
      ['referral', 'الإحالة', cash.referral, points.referral],
    ]
    for (const [key, label, cashValue, pointsValue] of ruleFields) {
      const row = element('div', undefined, 'form-row')
      const cashInput = element('input')
      cashInput.type = 'number'
      cashInput.min = '0'
      cashInput.max = '1500'
      cashInput.step = '1'
      cashInput.value = String(cashValue ?? 0)
      cashInput.setAttribute('aria-label', `قيمة ${label} النقدية`)
      const pointsInput = element('input')
      pointsInput.type = 'number'
      pointsInput.min = '0'
      pointsInput.max = '10000'
      pointsInput.value = String(pointsValue ?? 1)
      pointsInput.setAttribute('aria-label', `نقاط ${label}`)
      row.append(element('label', `${label} — الحد النقدي`), cashInput, element('label', `النقاط`), pointsInput)
      form.append(row)
      inputs[key] = { cashInput, pointsInput }
    }
    const policy = element('select')
    policy.setAttribute('aria-label', 'سياسة الرصيد غير المستلم')
    for (const [value, label] of [['', 'اختر سياسة الرصيد غير المستلم'], ['forfeit', 'يسقط بعد 30 يوماً'], ['invoice-credit', 'يُرحّل خصماً إلى الفاتورة']]) {
      const option = element('option', label)
      option.value = value
      policy.append(option)
    }
    policy.value = settings.unclaimedPolicy || ''
    const excusedLimit = element('input')
    excusedLimit.type = 'number'
    excusedLimit.min = '0'
    excusedLimit.max = '31'
    excusedLimit.step = '1'
    excusedLimit.value = String(settings.maxExcusedAbsences ?? 0)
    excusedLimit.setAttribute('aria-label', 'حد الغياب بعذر المقبول شهرياً')
    const excusedLabel = element('label', 'حد الغياب بعذر المقبول شهرياً')
    excusedLabel.append(excusedLimit)
    const settingsReason = element('input')
    settingsReason.required = true
    settingsReason.minLength = 5
    settingsReason.maxLength = 500
    settingsReason.placeholder = 'سبب تعديل قواعد البرنامج'
    const saveRules = element('button', 'حفظ قواعد البرنامج', 'button primary')
    saveRules.type = 'submit'
    form.append(excusedLabel, policy, settingsReason, saveRules)
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      saveRules.disabled = true
      try {
        const values = Object.fromEntries(Object.entries(inputs).map(([key, fields]) => [
          key, { cash: Number(fields.cashInput.value), points: Number(fields.pointsInput.value) },
        ]))
        await api('/api/admin/rewards', {
          method: 'POST',
          body: {
            action: 'settings',
            cash: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.cash])),
            points: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.points])),
            unclaimedPolicy: policy.value,
            maxExcusedAbsences: Number(excusedLimit.value),
            reason: settingsReason.value,
          },
        })
        await refreshData()
        render()
        showNotice('تم حفظ قواعد المكافآت.')
      } catch (error) {
        showNotice(error.message, true)
      } finally {
        saveRules.disabled = false
      }
    })
    view.append(form)

    const assignmentForm = element('form')
    assignmentForm.append(element('h3', 'نشر واجب'))
    const grade = element('select')
    const subject = element('select')
    const title = element('input')
    title.placeholder = 'عنوان الواجب'
    title.required = true
    title.maxLength = 150
    const dueAt = element('input')
    dueAt.type = 'date'
    dueAt.required = true
    const updateSubjects = () => {
      const selectedGrade = grades.find((item) => item.id === Number(grade.value))
      subject.replaceChildren(...(selectedGrade?.subjects ?? []).map((item) => {
        const option = element('option', item.name)
        option.value = item.id
        return option
      }))
    }
    for (const item of grades) {
      const option = element('option', item.title)
      option.value = String(item.id)
      grade.append(option)
    }
    grade.addEventListener('change', updateSubjects)
    updateSubjects()
    const publish = element('button', 'نشر الواجب', 'button secondary')
    publish.type = 'submit'
    assignmentForm.append(grade, subject, title, dueAt, publish)
    assignmentForm.addEventListener('submit', async (event) => {
      event.preventDefault()
      try {
        await api('/api/admin/rewards', {
          method: 'POST',
          body: { action: 'assignment', gradeId: Number(grade.value), subjectId: subject.value, title: title.value, dueAt: dueAt.value },
        })
        await refreshData()
        render()
        showNotice('تم نشر الواجب.')
      } catch (error) {
        showNotice(error.message, true)
      }
    })
    view.append(assignmentForm)

    const referralForm = element('form')
    referralForm.append(element('h3', 'تأكيد إحالة'))
    const referrer = element('select')
    const referred = element('select')
    const referralCode = element('input')
    referralCode.required = true
    referralCode.maxLength = 12
    referralCode.placeholder = 'رمز الإحالة الذي شاركه الطالب'
    for (const student of subscriptions) {
      const label = `${student.studentName || student.email || student.id} — ${student.grade || ''}`
      for (const select of [referrer, referred]) {
        const option = element('option', label)
        option.value = student.id
        select.append(option)
      }
    }
    const firstPaymentAt = element('input')
    firstPaymentAt.type = 'date'
    firstPaymentAt.required = true
    const noFamily = element('input')
    noFamily.type = 'checkbox'
    noFamily.required = true
    const noFamilyLabel = element('label', 'أؤكد أن الطرفين ليسا من الأسرة نفسها')
    noFamilyLabel.prepend(noFamily)
    const confirmReferral = element('button', 'تسجيل إحالة مؤكدة', 'button secondary')
    confirmReferral.type = 'submit'
    referralForm.append(referrer, referralCode, referred, firstPaymentAt, noFamilyLabel, confirmReferral)
    referralForm.addEventListener('submit', async (event) => {
      event.preventDefault()
      try {
        await api('/api/admin/rewards', {
          method: 'POST',
          body: {
            action: 'referral',
            referrerSubscriptionId: referrer.value,
            referralCode: referralCode.value,
            referredSubscriptionId: referred.value,
            firstPaymentAt: firstPaymentAt.value,
            sameFamilyConfirmed: noFamily.checked,
          },
        })
        await refreshData()
        render()
        showNotice('تم تأكيد الإحالة بعد تسجيل الاشتراك والدفع.')
      } catch (error) {
        showNotice(error.message, true)
      }
    })
    view.append(referralForm)

    const adjustmentForm = element('form')
    adjustmentForm.append(element('h3', 'تعديل يدوي موثّق للرصيد'))
    const adjustmentStudent = element('select')
    for (const student of subscriptions) {
      const option = element('option', `${student.studentName || student.email || student.id} — ${student.grade || ''}`)
      option.value = student.id
      adjustmentStudent.append(option)
    }
    const currency = element('select')
    for (const [value, label] of [['points', 'نقاط'], ['cash', 'حساب الرابح النقدي']]) {
      const option = element('option', label)
      option.value = value
      currency.append(option)
    }
    const amount = element('input')
    amount.type = 'number'
    amount.step = '1'
    amount.required = true
    amount.placeholder = 'المبلغ الموجب للإضافة والسالب للخصم'
    const adjustmentMonth = element('input')
    adjustmentMonth.type = 'month'
    adjustmentMonth.required = true
    adjustmentMonth.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    adjustmentMonth.setAttribute('aria-label', 'شهر التعديل')
    const adjustmentReason = element('input')
    adjustmentReason.required = true
    adjustmentReason.minLength = 5
    adjustmentReason.maxLength = 500
    adjustmentReason.placeholder = 'سبب التعديل (إلزامي)'
    const saveAdjustment = element('button', 'تسجيل التعديل', 'button secondary')
    saveAdjustment.type = 'submit'
    adjustmentForm.append(adjustmentStudent, currency, adjustmentMonth, amount, adjustmentReason, saveAdjustment)
    adjustmentForm.addEventListener('submit', async (event) => {
      event.preventDefault()
      try {
        await api('/api/admin/rewards', {
          method: 'POST',
          body: {
            action: 'adjust',
            subscriptionId: adjustmentStudent.value,
            currency: currency.value,
            month: adjustmentMonth.value,
            amount: Number(amount.value),
            reason: adjustmentReason.value,
          },
        })
        await refreshData()
        render()
        showNotice('سُجل التعديل اليدوي مع سببه والمسؤول عنه.')
      } catch (error) {
        showNotice(error.message, true)
      }
    })
    view.append(adjustmentForm)

    const month = element('input')
    month.type = 'month'
    const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1)
    month.value = `${previousMonth.getFullYear()}-${String(previousMonth.getMonth() + 1).padStart(2, '0')}`
    const loadMonth = element('button', 'تحميل كشف الشهر', 'button secondary')
    loadMonth.type = 'button'
    const closeMonth = element('button', 'إغلاق الشهر وفتح الاعتراضات 3 أيام', 'button primary')
    closeMonth.type = 'button'
    const monthControls = element('div', undefined, 'form-row')
    monthControls.append(month, loadMonth, closeMonth)
    view.append(element('h3', 'الكشف الشهري والاعتراضات'), monthControls)
    const resultsPanel = element('div')
    view.append(resultsPanel)
    const load = async () => {
      try {
        const result = await api(`/api/admin/rewards?month=${encodeURIComponent(month.value)}`)
        if (activeView !== 'rewards') return
        resultsPanel.replaceChildren(
          table(['الطالب', 'الصف', 'حضور', 'واجبات', 'نتائج', 'إحالات', 'النقدي ل.س', 'النقاط'], result.items.map((item) => {
            const row = element('tr')
            cell(row, item.studentName)
            cell(row, item.grade)
            cell(row, `${Math.round(item.metrics.attendanceRate * 100)}٪`)
            cell(row, `${Math.round(item.metrics.homeworkRate * 100)}٪`)
            cell(row, `${Math.round(item.metrics.resultRate * 100)}٪`)
            cell(row, item.metrics.counts.referral)
            cell(row, item.winnerAccount.earned)
            cell(row, item.points.balance)
            return row
          })),
        )
        const statements = result.rewards.statements.filter((item) => item.month === month.value)
        resultsPanel.append(element('h3', 'حالة الصرف'))
        resultsPanel.append(table(['الطالب', 'المبلغ', 'الحالة', 'الاعتراض', 'إجراء'], statements.map((statement) => {
          const row = element('tr')
          cell(row, statement.studentName)
          cell(row, statement.amount)
          cell(row, statement.status)
          cell(row, statement.objection?.status === 'open' ? statement.objection.reason : '—')
          const actions = []
          if (statement.objection?.status === 'open') {
            actions.push(button('معالجة الاعتراض', async () => {
              const response = window.prompt('اكتب رد الإدارة (واكتب قرار قبول أو رفض في بداية الرد).')
              if (!response) return
              const accepted = response.startsWith('قبول:')
              const reason = response.replace(/^(قبول:|رفض:)\s*/, '')
              await api('/api/admin/rewards', {
                method: 'POST',
                body: { action: 'statement', decision: 'resolve-objection', statementId: statement.id, resolution: accepted ? 'accept' : 'reject', reason, amount: statement.amount },
              })
            }))
          }
          if (statement.status === 'review') {
            const ready = Date.now() >= Date.parse(statement.reviewUntil) && statement.objection?.status !== 'open'
            actions.push(button(ready ? 'اعتماد الكشف' : 'بانتظار انتهاء المهلة', () => api('/api/admin/rewards', {
              method: 'POST', body: { action: 'statement', decision: 'approve', statementId: statement.id },
            }), ready ? 'primary' : 'secondary'))
          }
          if (statement.status === 'approved') {
            actions.push(button('تسجيل الصرف والاستلام', async () => {
              const method = window.prompt('اكتب cash للصرف النقدي أو invoice-credit للخصم من الفاتورة:', 'cash')
              if (!method) return
              const receivedBy = window.prompt('اسم المستلم:')
              const receiptReference = window.prompt('مرجع توقيع/إيصال الاستلام:')
              if (!receivedBy || !receiptReference) return
              await api('/api/admin/rewards', {
                method: 'POST',
                body: { action: 'statement', decision: 'pay', statementId: statement.id, method, receivedBy, receiptReference },
              })
            }, 'primary'))
          }
          if (actions.length) actionCell(row, actions)
          return row
        })))
        resultsPanel.append(element('h3', 'تسليمات الواجب قيد المراجعة'))
        const pending = result.rewards.submissions.filter((item) => item.status === 'pending')
        resultsPanel.append(table(['الطالب', 'الواجب', 'التسليم', 'إجراءات'], pending.map((submission) => {
          const row = element('tr')
          const student = subscriptions.find((item) => item.id === submission.subscriptionId)
          const assignment = result.rewards.assignments.find((item) => item.id === submission.assignmentId)
          cell(row, student?.studentName || submission.subscriptionId)
          cell(row, assignment?.title)
          cell(row, submission.text)
          actionCell(row, [
            button('اعتماد', () => api('/api/admin/rewards', {
              method: 'POST', body: { action: 'review-homework', submissionId: submission.id, decision: 'approve' },
            }), 'primary'),
            button('رفض', async () => {
              const reason = window.prompt('سبب رفض التسليم (إلزامي):')
              if (reason?.trim()) await api('/api/admin/rewards', {
                method: 'POST', body: { action: 'review-homework', submissionId: submission.id, decision: 'reject', reason },
              })
            }, 'danger'),
          ])
          return row
        })))
        resultsPanel.append(element('h3', 'سجل التعديلات اليدوية'))
        resultsPanel.append(table(['الطالب', 'العملة', 'القيمة', 'السبب', 'المسؤول', 'التاريخ'], result.rewards.adjustments.map((entry) => {
          const row = element('tr')
          cell(row, subscriptions.find((item) => item.id === entry.subscriptionId)?.studentName || entry.subscriptionId)
          cell(row, entry.currency === 'points' ? 'نقاط' : 'ل.س')
          cell(row, entry.amount)
          cell(row, entry.reason)
          cell(row, entry.createdBy)
          cell(row, entry.createdAt)
          return row
        })))
      } catch (error) {
        showNotice(error.message, true)
      }
    }
    loadMonth.addEventListener('click', load)
    closeMonth.addEventListener('click', async () => {
      try {
        await api('/api/admin/rewards', { method: 'POST', body: { action: 'close-month', month: month.value } })
        showNotice('أُغلق الشهر وبدأت مهلة المراجعة والاعتراض لثلاثة أيام.')
        await load()
      } catch (error) {
        showNotice(error.message, true)
      }
    })
    await load()
  }

  function renderAttendance() {
    const grades = currentData.catalog.grades || []
    if (!grades.length) {
      view.append(element('p', 'لا توجد صفوف مرتبطة بهذا الحساب.', 'empty'))
      return
    }
    const controls = element('div', undefined, 'form-row')
    const gradeSelect = element('select')
    gradeSelect.setAttribute('aria-label', 'الصف')
    const subjectSelect = element('select')
    subjectSelect.setAttribute('aria-label', 'المادة')
    const date = element('input')
    date.type = 'date'
    date.value = new Date().toISOString().slice(0, 10)
    date.setAttribute('aria-label', 'التاريخ')
    for (const grade of grades) {
      const option = element('option', grade.title)
      option.value = String(grade.id)
      gradeSelect.append(option)
    }
    const updateSubjects = () => {
      const selectedGrade = grades.find((item) => item.id === Number(gradeSelect.value))
      subjectSelect.replaceChildren()
      for (const subject of selectedGrade?.subjects ?? []) {
        const option = element('option', subject.name)
        option.value = subject.id
        subjectSelect.append(option)
      }
    }
    gradeSelect.addEventListener('change', updateSubjects)
    updateSubjects()
    const load = element('button', 'تحميل الحضور', 'button secondary')
    load.type = 'button'
    const form = element('form')
    const roster = element('div')
    load.addEventListener('click', async () => {
      load.disabled = true
      try {
        const params = new URLSearchParams({
          gradeId: gradeSelect.value,
          subjectId: subjectSelect.value,
          date: date.value,
        })
        const result = await api(`/api/admin/attendance?${params}`)
        const students = result.students
        const records = new Map(result.records.map((record) => [record.studentId, record.status]))
        roster.replaceChildren()
        const rows = students.map((student) => {
          const row = element('tr')
          cell(row, student.studentName)
          cell(row, student.grade)
          const statusCell = element('td')
          const status = element('select')
          status.dataset.studentId = student.id
          status.setAttribute('aria-label', `حالة ${student.studentName}`)
          const options = [
            ['', 'غير مسجل'],
            ['present', 'حاضر'],
            ['absent', 'غائب'],
            ['late', 'متأخر'],
            ['excused', 'بعذر'],
          ]
          for (const [value, label] of options) {
            const option = element('option', label)
            option.value = value
            status.append(option)
          }
          status.value = records.get(student.id) || ''
          statusCell.append(status)
          row.append(statusCell)
          return row
        })
        roster.append(table(['الطالب', 'الصف', 'الحالة'], rows))
        if (!students.length) roster.append(element('p', 'لا يوجد طلاب مسجلون في هذه المادة.', 'empty'))
      } catch (error) {
        showNotice(error.message, true)
      } finally {
        load.disabled = false
      }
    })
    const save = element('button', 'حفظ الحضور', 'button primary')
    save.type = 'submit'
    form.append(roster, save)
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      const entries = [...roster.querySelectorAll('select[data-student-id]')]
        .filter((select) => select.value)
        .map((select) => ({ studentId: select.dataset.studentId, status: select.value }))
      if (!entries.length) {
        showNotice('حدد حالة طالب واحد على الأقل.', true)
        return
      }
      save.disabled = true
      try {
        const result = await api('/api/admin/attendance', {
          method: 'POST',
          body: {
            gradeId: Number(gradeSelect.value),
            subjectId: subjectSelect.value,
            date: date.value,
            entries,
          },
        })
        showNotice(`تم حفظ حضور ${result.saved} طالب.`)
        load.click()
      } catch (error) {
        showNotice(error.message, true)
      } finally {
        save.disabled = false
      }
    })
    controls.append(gradeSelect, subjectSelect, date, load)
    view.append(controls, form)
  }

  function renderMarks() {
    if (currentRole === 'staff') {
      const rows = currentData.marks.map((mark) => {
        const row = element('tr')
        cell(row, mark.studentName || mark.subscriptionId)
        cell(row, mark.subject)
        cell(row, mark.exam)
        cell(row, mark.term)
        cell(row, `${mark.score} / ${mark.maxScore}`)
        cell(row, mark.date)
        return row
      })
      view.append(table(['الطالب', 'المادة', 'الاختبار', 'الفصل', 'العلامة', 'التاريخ'], rows))
      return
    }
    const grades = currentData.catalog.grades || []
    if (!grades.length) {
      view.append(element('p', 'أضف صفوفاً ومواد إلى الكتالوج أولاً.', 'empty'))
      return
    }

    const form = element('form')
    const controls = element('div', undefined, 'form-row')
    const gradeSelect = element('select')
    gradeSelect.setAttribute('aria-label', 'الصف')
    const subjectSelect = element('select')
    subjectSelect.setAttribute('aria-label', 'المادة')
    const exam = element('input')
    exam.placeholder = 'اسم الاختبار'
    exam.required = true
    exam.maxLength = 120
    const term = element('input')
    term.placeholder = 'الفصل'
    term.required = true
    term.maxLength = 120
    const maxScore = element('input')
    maxScore.type = 'number'
    maxScore.min = '1'
    maxScore.max = '100000'
    maxScore.value = '100'
    maxScore.required = true
    maxScore.setAttribute('aria-label', 'العلامة العظمى')
    const date = element('input')
    date.type = 'date'
    date.value = new Date().toISOString().slice(0, 10)
    date.required = true
    date.setAttribute('aria-label', 'التاريخ')
    for (const grade of grades) {
      const option = element('option', grade.title)
      option.value = String(grade.id)
      gradeSelect.append(option)
    }
    const updateSubjects = () => {
      const selectedGrade = grades.find((item) => item.id === Number(gradeSelect.value))
      subjectSelect.replaceChildren()
      for (const subject of selectedGrade?.subjects ?? []) {
        const option = element('option', subject.name)
        option.value = subject.id
        subjectSelect.append(option)
      }
    }
    gradeSelect.addEventListener('change', updateSubjects)
    updateSubjects()
    controls.append(gradeSelect, subjectSelect, exam, term, maxScore, date)
    const loadRoster = element('button', 'تحميل قائمة الطلاب', 'button secondary')
    loadRoster.type = 'button'
    const roster = element('div')
    let students = []
    loadRoster.addEventListener('click', async () => {
      loadRoster.disabled = true
      try {
        const params = new URLSearchParams({
          gradeId: gradeSelect.value,
          subjectId: subjectSelect.value,
        })
        const result = await api(`/api/admin/marks/roster?${params}`)
        students = result.items
        roster.replaceChildren()
        if (!students.length) roster.append(element('p', 'لا يوجد طلاب مسجلون في هذه المادة.', 'empty'))
        for (const student of students) {
          const label = element('label', `${student.studentName} — ${student.grade}`)
          const score = element('input')
          score.type = 'number'
          score.min = '0'
          score.max = maxScore.value
          score.step = 'any'
          score.dataset.subscriptionId = student.id
          score.setAttribute('aria-label', `علامة ${student.studentName}`)
          const row = element('div', undefined, 'form-row')
          row.append(label, score)
          roster.append(row)
        }
      } catch (error) {
        showNotice(error.message, true)
      } finally {
        loadRoster.disabled = false
      }
    })
    const submit = element('button', 'حفظ العلامات', 'button primary')
    submit.type = 'submit'
    form.append(controls, loadRoster, roster, submit)
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (!students.length) {
        showNotice('حمّل قائمة الطلاب أولاً.', true)
        return
      }
      const entries = [...roster.querySelectorAll('input[data-subscription-id]')]
        .filter((input) => input.value !== '')
        .map((input) => ({
          subscriptionId: input.dataset.subscriptionId,
          score: Number(input.value),
        }))
      if (!entries.length) {
        showNotice('أدخل علامة طالب واحد على الأقل.', true)
        return
      }
      submit.disabled = true
      try {
        const result = await api('/api/admin/marks/entry', {
          method: 'POST',
          body: {
            gradeId: Number(gradeSelect.value),
            subjectId: subjectSelect.value,
            exam: exam.value,
            term: term.value,
            maxScore: Number(maxScore.value),
            date: date.value,
            entries,
          },
        })
        await refreshData()
        render()
        showNotice(`تم حفظ ${result.count} علامة.`)
      } catch (error) {
        showNotice(error.message, true)
      } finally {
        submit.disabled = false
      }
    })
    view.append(form)
  }

  function render() {
    if (!currentData) return
    renderSummary()
    view.replaceChildren()
    view.classList.remove('view-enter')
    void view.offsetWidth
    view.classList.add('view-enter')
    const title = {
      requests: 'طلبات التسجيل',
      subscriptions: 'الاشتراكات',
      teachers: 'إدارة الأساتذة',
      announcements: 'الإعلانات',
      moderation: 'إدارة المجتمع',
      marks: 'إدخال العلامات',
      attendance: 'تسجيل الحضور',
      rewards: 'المكافآت والرصيد',
      catalog: 'محتوى التطبيق',
    }[activeView]
    const heading = element('div', undefined, 'view-heading')
    heading.append(element('h2', title))
    const headingActions = element('div', undefined, 'heading-actions')
    const liveStatus = element('span', lastRefreshAt
      ? `آخر تحديث ${lastRefreshAt.toLocaleTimeString('ar')}`
      : 'متصل بالبيانات', 'live-status')
    liveStatus.prepend(element('span', undefined, 'live-dot'))
    headingActions.append(liveStatus)
    headingActions.append(button('تحديث البيانات', async () => {
      await refreshData()
      render()
    }))
    heading.append(headingActions)
    view.append(heading)
    if (activeView === 'requests') renderRequests()
    if (activeView === 'subscriptions') renderSubscriptions()
    if (activeView === 'teachers') renderTeachers()
    if (activeView === 'announcements') renderAnnouncements()
    if (activeView === 'moderation') renderModeration()
    if (activeView === 'marks') renderMarks()
    if (activeView === 'attendance') renderAttendance()
    if (activeView === 'rewards') renderRewards()
    if (activeView === 'catalog') renderCatalog()
  }

  async function refreshData() {
    dashboard?.setAttribute('aria-busy', 'true')
    view.classList.add('is-loading')
    view.setAttribute('aria-busy', 'true')
    view.prepend(createLoadingOverlay())
    try {
      currentData = await api('/api/admin/data')
      lastRefreshAt = new Date()
    } finally {
      dashboard?.setAttribute('aria-busy', 'false')
      view.classList.remove('is-loading')
      view.removeAttribute('aria-busy')
      view.querySelector('.loading-overlay')?.remove()
    }
  }

  async function openDashboard(role) {
    configureRole(role)
    await refreshData()
    loginPanel.classList.add('hidden')
    dashboard.classList.remove('hidden')
    logoutButton.classList.remove('hidden')
    render()
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault()
    hideNotice()
    const submit = loginForm.querySelector('button[type="submit"]')
    submit.disabled = true
    try {
      const code = new FormData(loginForm).get('code')
      staffToken = ''
      sessionStorage.removeItem('elite_staff_session')
      await api('/api/admin/login', { method: 'POST', body: { code } })
      loginForm.reset()
      await openDashboard('admin')
      showNotice('تم تسجيل الدخول.')
    } catch (error) {
      showNotice(error.message, true)
    } finally {
      submit.disabled = false
    }
  })

  logoutButton.addEventListener('click', async () => {
    try {
      await api(currentRole === 'admin' ? '/api/admin/logout' : '/api/staff/logout', { method: 'POST' })
    } catch (error) {
      showNotice(error.message, true)
    }
    staffToken = ''
    sessionStorage.removeItem('elite_staff_session')
    currentData = null
    loginPanel.classList.remove('hidden')
    dashboard.classList.add('hidden')
    logoutButton.classList.add('hidden')
    showNotice('تم تسجيل الخروج.')
  })

  document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
    activeView = tab.dataset.view
    syncNavigation()
    render()
  }))

  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
      event.preventDefault()
      view.querySelector('.table-toolbar input[type="search"]')?.focus()
    }
    if (event.key === 'Escape') {
      const search = view.querySelector('.table-toolbar input[type="search"]')
      if (search && document.activeElement === search) {
        search.value = ''
        search.dispatchEvent(new Event('input'))
        search.blur()
      }
    }
  })

  async function restoreSession() {
    if (staffToken) {
      try {
        const result = await api('/api/staff/session')
        await openDashboard(result.staff.accessRole)
        hideNotice()
        return
      } catch {
        staffToken = ''
        sessionStorage.removeItem('elite_staff_session')
      }
    }
    try {
      await api('/api/admin/session')
      await openDashboard('admin')
      hideNotice()
    } catch {
      loginPanel.classList.remove('hidden')
      dashboard.classList.add('hidden')
      logoutButton.classList.add('hidden')
    }
  }

  restoreSession().catch(() => {
    loginPanel.classList.remove('hidden')
    dashboard.classList.add('hidden')
    logoutButton.classList.add('hidden')
  })
})()

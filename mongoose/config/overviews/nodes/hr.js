import { linkTo } from '../../../../services/linkService.js';
// HR records: sickness absence, family leave, disciplinary and grievance
// cases, reviews, and starter/leaver checklists. Reminders come from
// hrComplianceService; these figures show the same rows. Absence, family
// leave and cases are HR approveModels, so their figures only show to those
// who can open them (the engine checks the same permissions as the routes).
const employeeCol = { field: 'employeeId', label: 'Employee', ref: { model: 'employee', field: 'name' } };

export default [
  {
    id: 'absenceRecord',
    model: 'absenceRecord',
    label: { one: 'Sickness absence', many: 'Sickness absence' },
    icon: 'bi-thermometer-half',
    description: 'Spells of sickness, fit notes and return-to-work conversations.',
    parents: ['human'],
    overviewPath: '/overview/absenceRecord',
    listPath: '/absenceRecords',
    list: {
      columns: [
        { field: 'employeeId', label: 'Employee' },
        { field: 'startDate', label: 'From' },
        { field: 'endDate', label: 'Back' },
        { field: 'reason', label: 'Reason' },
        { field: 'selfCertified', label: 'Self-certified' },
        { field: 'workRelated', label: 'Work-related' },
      ],
    },
    actions: [{ label: 'Record sickness', href: linkTo('absenceRecord', null, 'create'), op: 'c' }],
    figures: {
      // Off now: started, and no end date or one still to come.
      off: { label: 'Off sick now', severity: 'warning', where: { startDate: { $beforeNow: true }, $or: [{ endDate: null }, { endDate: { $afterNow: true } }] } },
      fitNoteNeeded: {
        label: 'Fit note needed',
        hint: 'Off more than 7 days with no fit note recorded',
        severity: 'critical',
        where: { $or: [{ endDate: null }, { endDate: { $afterNow: true } }], startDate: { $notAfterDays: -7 }, 'fitNote.receivedDate': { $set: false } },
      },
      rtwMissing: {
        label: 'Return-to-work not recorded',
        hint: 'Back at work with no return-to-work conversation',
        severity: 'warning',
        where: { endDate: { $beforeNow: true }, 'returnToWork.date': { $set: false } },
      },
      recent: { label: 'Spells started in the last 90 days', where: { startDate: { $withinPastDays: 90 } } },
      workRelated: { label: 'Work-related', where: { workRelated: true } },
    },
    summary: ['off', 'fitNoteNeeded', 'rtwMissing'],
    overview: {
      figures: ['off', 'fitNoteNeeded', 'rtwMissing', 'recent', 'workRelated'],
      breakdowns: [{ label: 'By reason, last 90 days', by: 'reason', where: { startDate: { $withinPastDays: 90 } } }],
      lists: [
        { figure: 'off', sort: { startDate: 1 }, limit: 10,
          columns: [employeeCol, { field: 'startDate', label: 'Off since', format: 'date' }, { field: 'fitNote.receivedDate', label: 'Fit note', format: 'date' }] },
        { figure: 'rtwMissing', sort: { endDate: -1 }, limit: 10,
          columns: [employeeCol, { field: 'startDate', label: 'From', format: 'date' }, { field: 'endDate', label: 'Back', format: 'date' }] },
      ],
    },
  },
  {
    id: 'familyLeave',
    model: 'familyLeave',
    label: { one: 'Family leave', many: 'Family leave' },
    icon: 'bi-balloon-heart',
    description: 'Maternity, paternity, adoption, shared parental, neonatal, carer\'s and bereavement leave.',
    parents: ['human'],
    overviewPath: '/overview/familyLeave',
    listPath: '/familyLeaves',
    list: {
      columns: [
        { field: 'employeeId', label: 'Employee' },
        { field: 'type', label: 'Type' },
        { field: 'startDate', label: 'From' },
        { field: 'endDate', label: 'To' },
        { field: 'expectedReturnDate', label: 'Expected back' },
        { field: 'statutoryPay', label: 'Statutory pay' },
        { field: 'kitDaysUsed', label: 'KIT days' },
      ],
    },
    actions: [{ label: 'Record family leave', href: linkTo('familyLeave', null, 'create'), op: 'c' }],
    figures: {
      onLeave: {
        label: 'On leave now',
        where: { startDate: { $beforeNow: true }, $or: [{ endDate: null }, { endDate: { $afterNow: true } }] },
      },
      startingSoon: { label: 'Starting in 60 days', severity: 'warning', where: { startDate: { $withinNextDays: 60 } } },
      returningSoon: { label: 'Due back in 30 days', severity: 'warning', where: { expectedReturnDate: { $withinNextDays: 30 } } },
      payUndecided: { label: 'Statutory pay not decided', severity: 'warning', where: { statutoryPay: 'Not decided' } },
    },
    summary: ['onLeave', 'startingSoon', 'returningSoon'],
    overview: {
      figures: ['onLeave', 'startingSoon', 'returningSoon', 'payUndecided'],
      breakdowns: [{ label: 'By type', by: 'type' }],
      lists: [
        { figure: 'returningSoon', sort: { expectedReturnDate: 1 }, limit: 10,
          columns: [employeeCol, { field: 'type', label: 'Type' }, { field: 'expectedReturnDate', label: 'Due back', format: 'date' }] },
      ],
    },
  },
  {
    id: 'hrCase',
    model: 'hrCase',
    label: { one: 'Case', many: 'Disciplinary & grievance' },
    icon: 'bi-shield-exclamation',
    description: 'Disciplinary, grievance and capability cases, and live warnings.',
    parents: ['human'],
    overviewPath: '/overview/hrCase',
    listPath: '/hrCases',
    list: {
      columns: [
        { field: 'employeeId', label: 'Employee' },
        { field: 'type', label: 'Type' },
        { field: 'status', label: 'Status' },
        { field: 'raisedDate', label: 'Raised' },
        { field: 'hearingDate', label: 'Hearing' },
        { field: 'outcome', label: 'Outcome' },
        { field: 'warningExpiryDate', label: 'Warning expires' },
      ],
    },
    actions: [{ label: 'Open a case', href: linkTo('hrCase', null, 'create'), op: 'c' }],
    figures: {
      open: { label: 'Open cases', severity: 'warning', where: { status: { $ne: 'Closed' } } },
      hearingsSoon: { label: 'Hearings in 14 days', severity: 'warning', where: { hearingDate: { $withinNextDays: 14 } } },
      liveWarnings: { label: 'Live warnings', where: { warningExpiryDate: { $afterNow: true } } },
    },
    summary: ['open', 'hearingsSoon'],
    overview: {
      figures: ['open', 'hearingsSoon', 'liveWarnings'],
      breakdowns: [{ label: 'Open, by type', by: 'type', where: { status: { $ne: 'Closed' } } }],
      lists: [
        { figure: 'open', sort: { raisedDate: 1 }, limit: 10,
          columns: [employeeCol, { field: 'type', label: 'Type' }, { field: 'status', label: 'Status' }, { field: 'raisedDate', label: 'Raised', format: 'date' }] },
      ],
    },
  },
  {
    id: 'employeeReview',
    model: 'employeeReview',
    label: { one: 'Review', many: 'Reviews' },
    icon: 'bi-clipboard-check',
    description: 'Probation reviews, appraisals and one-to-ones.',
    parents: ['human'],
    overviewPath: '/overview/employeeReview',
    listPath: '/employeeReviews',
    list: {
      columns: [
        { field: 'employeeId', label: 'Employee' },
        { field: 'type', label: 'Type' },
        { field: 'reviewDate', label: 'Date' },
        { field: 'reviewer', label: 'Reviewer' },
        { field: 'outcome', label: 'Outcome' },
        { field: 'nextReviewDate', label: 'Next review' },
      ],
    },
    actions: [{ label: 'Record a review', href: linkTo('employeeReview', null, 'create'), op: 'c' }],
    figures: {
      overdue: { label: 'Next review overdue', severity: 'critical', where: { nextReviewDate: { $beforeNow: true } } },
      dueSoon: { label: 'Reviews due in 30 days', severity: 'warning', where: { nextReviewDate: { $withinNextDays: 30 } } },
      recent: { label: 'Held in the last 90 days', where: { reviewDate: { $withinPastDays: 90 } } },
    },
    summary: ['overdue', 'dueSoon'],
    overview: {
      figures: ['overdue', 'dueSoon', 'recent'],
      breakdowns: [{ label: 'By type', by: 'type' }],
      lists: [
        { figure: 'dueSoon', sort: { nextReviewDate: 1 }, limit: 10,
          columns: [employeeCol, { field: 'type', label: 'Type' }, { field: 'nextReviewDate', label: 'Due', format: 'date' }] },
      ],
    },
  },
  {
    id: 'employeeChecklist',
    model: 'employeeChecklist',
    label: { one: 'Checklist', many: 'Starters & leavers' },
    icon: 'bi-list-check',
    description: 'Who is joining or leaving and what is still open. Most steps fill themselves in from the records.',
    parents: ['human'],
    overviewPath: '/overview/employeeChecklist',
    listPath: '/employeeChecklists',
    list: {
      columns: [
        { field: 'employeeId', label: 'Employee' },
        { field: 'type', label: 'Type' },
        { field: 'dueDate', label: 'Start / last day' },
        { field: 'completedDate', label: 'Completed' },
      ],
    },
    actions: [{ label: 'Start a checklist', href: linkTo('employeeChecklist', null, 'create'), op: 'c' }],
    figures: {
      open: { label: 'Open checklists', severity: 'warning', where: { completedDate: { $set: false } } },
      starters: { label: 'Open starters', where: { type: 'Starter', completedDate: { $set: false } } },
      leavers: { label: 'Open leavers', where: { type: 'Leaver', completedDate: { $set: false } } },
      overdue: { label: 'Past their date, still open', severity: 'critical', where: { completedDate: { $set: false }, dueDate: { $beforeNow: true } } },
    },
    summary: ['open', 'overdue'],
    overview: {
      figures: ['open', 'starters', 'leavers', 'overdue'],
      lists: [
        { figure: 'open', sort: { dueDate: 1 }, limit: 10,
          columns: [employeeCol, { field: 'type', label: 'Type' }, { field: 'dueDate', label: 'Date', format: 'date' }] },
      ],
    },
  },
];

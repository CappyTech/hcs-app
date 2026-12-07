import { linkTo } from '../../../../services/linkService.js';
// Projects area: hcs-app sites and their weekly assignments, and the
// KashFlow projects they're billed against (REST, written by hcs-sync).
const OPEN_SITE = { status: { $ne: 'Completed' } };
const ACTIVE_PROJECT = { Status: { $nin: ['Completed', 'Archived'] } };
// Same test as kashflowProjectService.computeFinancials: income recorded but below target
const BELOW_TARGET = { $expr: { $and: [{ $gt: ['$ActualSalesAmount', 0] }, { $lt: ['$ActualSalesAmount', '$TargetSalesAmount'] }] } };
const MET_TARGET = { $expr: { $and: [{ $gt: ['$TargetSalesAmount', 0] }, { $gt: ['$ActualSalesAmount', 0] }, { $gte: ['$ActualSalesAmount', '$TargetSalesAmount'] }] } };
const siteCol = { field: 'siteId', label: 'Site', ref: { model: 'site', field: 'title' } };

export default [
  {
    id: 'site',
    model: 'site',
    label: { one: 'Site', many: 'Sites' },
    icon: 'bi-file-earmark-text',
    description: 'Jobs on the go: what is running, starting, overdue or about to end.',
    parents: ['projects'],
    overviewPath: '/overview/site',
    listPath: '/sites',
    list: {
      columns: [
        { field: 'title', label: 'Name' },
        { field: 'status', label: 'Current Status' },
        { field: 'startDate', label: 'Start Date' },
        { field: 'endDate', label: 'End Date' },
        // Before the other plain fields: the rows layout shows only two of them.
        { field: 'siteManagers', label: 'Site managers' },
        { field: 'location', label: 'Address' },
        { field: 'projectId', label: 'Project' },
        { field: 'locationId', label: 'Saved location' },
        { field: 'notes', label: 'Notes' },
      ],
    },
    actions: [{ label: 'New site', href: linkTo('site', null, 'create'), op: 'c' }],
    figures: {
      inProgress: { label: 'In progress', where: { status: 'In Progress' } },
      planned: { label: 'Planned', where: { status: 'Planned' } },
      overdue: { label: 'Past their end date', hint: 'Not completed, end date passed', severity: 'critical', where: { ...OPEN_SITE, endDate: { $beforeNow: true } } },
      endingSoon: { label: 'Ending in 30 days', severity: 'warning', where: { ...OPEN_SITE, endDate: { $withinNextDays: 30 } } },
      startingSoon: { label: 'Starting in 30 days', where: { status: 'Planned', startDate: { $withinNextDays: 30 } } },
      completedYear: { label: 'Completed in the last year', where: { status: 'Completed', endDate: { $withinPastDays: 365 } } },
      // Saved view "My live sites": running sites that name the viewer.
      mine: { label: 'My live sites', hint: 'In progress and naming you as a site manager or supervisor', where: { status: 'In Progress', siteManagers: { $me: true } } },
      noSiteManager: { label: 'Open with no site manager', hint: 'Site roles can\'t see a site until someone is named on it', severity: 'warning', where: { ...OPEN_SITE, 'siteManagers.0': { $exists: false } } },
    },
    summary: ['inProgress', 'overdue', 'endingSoon'],
    overview: {
      figures: ['inProgress', 'planned', 'overdue', 'endingSoon', 'startingSoon', 'noSiteManager', 'completedYear'],
      breakdowns: [{ label: 'By status', by: 'status' }],
      lists: [
        { figure: 'overdue', sort: { endDate: 1 }, limit: 10,
          columns: [{ field: 'title', label: 'Site' }, { field: 'endDate', label: 'Was due', format: 'date' }, { field: 'status', label: 'Status' }] },
        { figure: 'endingSoon', sort: { endDate: 1 }, limit: 10,
          columns: [{ field: 'title', label: 'Site' }, { field: 'endDate', label: 'Ends', format: 'date' }] },
        { figure: 'startingSoon', sort: { startDate: 1 }, limit: 10,
          columns: [{ field: 'title', label: 'Site' }, { field: 'startDate', label: 'Starts', format: 'date' }] },
      ],
      panels: ['sitesWithoutAssignments'],
      related: ['assignment.thisWeek', 'assignment.unstaffed'],
    },
  },
  {
    id: 'assignment',
    model: 'assignment',
    label: { one: 'Assignment', many: 'Assignments' },
    icon: 'bi-calendar-week',
    description: 'Who is on which site, week by week.',
    parents: ['projects'],
    overviewPath: '/overview/assignment',
    listPath: '/assignments',
    list: {
      columns: [
        { field: 'title', label: 'Title' },
        { field: 'siteId', label: 'Site' },
        { field: 'weekStart', label: 'Week Start' },
        { field: 'status', label: 'Status' },
        { field: 'estimatedHours', label: 'Estimated Hours' },
        { field: 'assignedEmployees', label: 'Assigned Employees' },
        { field: 'assignedSubcontractors', label: 'Assigned Subcontractors' },
      ],
    },
    actions: [{ label: 'New assignment', href: linkTo('assignment', null, 'create'), op: 'c' }],
    figures: {
      thisWeek: { label: 'Assignments this week', where: { weekStart: { $withinPastDays: 7 } } },
      upcoming: { label: 'Booked for the next 4 weeks', where: { weekStart: { $withinNextDays: 28 } } },
      unstaffed: {
        label: 'Not done and nobody assigned',
        severity: 'warning',
        where: { status: { $ne: 'Done' }, assignedEmployees: { $size: 0 }, assignedSubcontractors: { $size: 0 } },
      },
      inProgress: { label: 'In progress', where: { status: 'In Progress' } },
    },
    summary: ['thisWeek', 'unstaffed'],
    overview: {
      figures: ['thisWeek', 'upcoming', 'inProgress', 'unstaffed'],
      breakdowns: [{ label: 'Not done, by status', by: 'status', where: { status: { $ne: 'Done' } } }],
      lists: [
        { figure: 'thisWeek', sort: { weekStart: 1 }, limit: 15,
          columns: [{ field: 'title', label: 'Assignment' }, siteCol, { field: 'weekStart', label: 'Week of', format: 'date' }, { field: 'status', label: 'Status' }] },
        { figure: 'unstaffed', sort: { weekStart: 1 }, limit: 10,
          columns: [{ field: 'title', label: 'Assignment' }, siteCol, { field: 'weekStart', label: 'Week of', format: 'date' }] },
      ],
      related: ['site.overdue'],
    },
  },
  {
    id: 'project',
    model: 'project',
    label: { one: 'KashFlow project', many: 'KashFlow projects' },
    icon: 'bi-kanban',
    description: 'Projects in KashFlow: income against target, and which can be closed.',
    parents: ['projects'],
    overviewPath: '/overview/project',
    listPath: '/projects',
    list: {
      columns: [
        { field: 'Number', label: 'Job Ref' },
        { field: 'Name', label: 'Name' },
        { field: 'Status', label: 'Status' },
        { field: 'CustomerCode', label: 'Customer' },
        { field: 'CustomerName', label: 'Customer Name' },
        { field: 'Reference', label: 'Reference' },
        { field: 'Description', label: 'Description' },
        { field: 'Note', label: 'Note' },
        { field: 'StartDate', label: 'Start' },
        { field: 'EndDate', label: 'End' },
        { field: 'ActualSalesAmount', label: 'Actual Sales' },
        { field: 'ActualPurchasesAmount', label: 'Actual Purchases' },
        { field: 'WorkInProgressAmount', label: 'WIP' },
        { field: 'TargetSalesAmount', label: 'Target Sales' },
        { field: 'TargetPurchasesAmount', label: 'Target Purchases' },
        { field: 'AssociatedQuotesCount', label: 'Quotes' },
      ],
    },
    figures: {
      active: { label: 'Active projects', where: ACTIVE_PROJECT },
      belowTarget: { label: 'Income below target', hint: 'Income recorded, but less than the target', severity: 'critical', where: { ...ACTIVE_PROJECT, ...BELOW_TARGET } },
      metTarget: { label: 'Met target, ready to close', severity: 'warning', where: { ...ACTIVE_PROJECT, ...MET_TARGET } },
      // No WorkInProgressAmount figure: its meaning in KashFlow isn't clear, and the live total was misleading.
    },
    summary: ['active', 'belowTarget', 'metTarget'],
    overview: {
      figures: ['active', 'belowTarget', 'metTarget'],
      breakdowns: [{ label: 'By status', by: 'Status' }],
      panels: ['projectFinancials'],
    },
  },
];

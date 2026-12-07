/**
 * Built-in saved views: a few ready-made list views per area, seeded into the
 * savedView collection at startup (savedViewService.seedBuiltIns). The code is
 * the source of truth: a changed entry updates its document, a removed one is
 * deleted. Nobody can edit or delete a built-in view in the app; anyone can
 * open one and save their own copy with changes.
 *
 *   key     stable id (builtInKey)
 *   name    what people see
 *   list    the list's name (listControllerConfig / overview node list)
 *   query   the list page's query: `view` is an overview figure
 *           (config/overviews), plus search, tab, f_<field>, sort, order, cols
 *
 * Generic only: no company names, people or numbers.
 */
export default [
  // Projects
  { key: 'my-live-sites', name: 'My live sites', description: 'Sites in progress that name you as a site manager or supervisor.',
    list: 'site', query: { view: 'site.mine', sort: 'endDate', order: 'asc' } },
  { key: 'sites-nobody-in-charge', name: 'Sites with nobody in charge', description: 'Open sites with no site manager or supervisor named.',
    list: 'site', query: { view: 'site.noSiteManager' } },
  { key: 'sites-past-end', name: 'Sites past their end date', description: 'Not completed, end date passed.',
    list: 'site', query: { view: 'site.overdue', sort: 'endDate', order: 'asc' } },

  // Fleet
  { key: 'vans-due-mot', name: 'Vans due MOT', description: 'Vans whose MOT has run out or runs out within 30 days.',
    list: 'vehicle', query: { view: 'vehicle.motDue', sort: 'motExpiryDate', order: 'asc', cols: 'registrationNumber,make,model,motExpiryDate,employeeId,availabilityStatus' } },
  { key: 'vehicles-off-road', name: 'Vehicles off the road', description: 'Under maintenance or out of service.',
    list: 'vehicle', query: { view: 'vehicle.offRoad' } },

  // People
  { key: 'my-open-tasks', name: 'My open tasks', description: 'Tasks given to you that are not done yet.',
    list: 'task', query: { view: 'task.mine', sort: 'dueDate', order: 'asc' } },
  { key: 'right-to-work-due', name: 'Right to work checks due', description: 'Right to work expiring soon or expired.',
    list: 'employee', query: { view: 'employee.rightToWorkDue' } },
  { key: 'leave-to-decide', name: 'Leave waiting for a decision', description: 'Holiday requests nobody has approved or turned down yet.',
    list: 'holidayRequest', query: { view: 'holidayRequest.pending', sort: 'startDate', order: 'asc' } },

  // Money
  { key: 'overdue-invoices', name: 'Overdue invoices', description: 'Invoices past their due date and not fully paid.',
    list: 'invoice', query: { view: 'invoice.overdue' } },
  { key: 'purchases-due-week', name: 'Purchases due this week', description: 'Supplier bills falling due in the next 7 days.',
    list: 'purchase', query: { view: 'purchase.dueWeek' } },

  // Health & Safety
  { key: 'training-expired', name: 'Training expired', description: 'Training records past their expiry date.',
    list: 'trainingRecord', query: { view: 'trainingRecord.expired' } },
  { key: 'accidents-open', name: 'Open accident reports', description: 'Accident and near-miss reports not yet closed.',
    list: 'accidentReport', query: { view: 'accidentReport.open' } },

  // Admin
  { key: 'users-without-2fa', name: 'Users without two-step sign-in', description: 'Accounts that have not set up two-step sign-in.',
    list: 'user', query: { view: 'user.without2FA' } },
];

# HR & Payroll

Attendance and payroll for contract labour across several sites. Hosted on Vercel, with data and logins on Supabase.

- `index.html`: page and styles
- `payroll.js`: salary rules and the Excel importer
- `app.js`: screens, saving, files and reports
- `cloud.js`: sign in and calls to Supabase
- `supabase/schema.sql`: tables and the role checks (already applied when the project is set up; do not run twice)
- `supabase/functions/hr-users`: creates and manages logins

Roles: Admin, HR, Site supervisor, Checker, Approver. The database checks the role on every request.

Never commit payroll Excel files, payslips, bank files, setup codes or service keys to this repository.

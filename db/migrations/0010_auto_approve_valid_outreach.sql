-- Passing CloutLabs outreach drafts are auto-approved; safety-check failures remain held for staff.
ALTER TABLE ol_settings
  ALTER COLUMN manual_review_first_n SET DEFAULT 0;

UPDATE ol_settings
   SET manual_review_first_n = 0
 WHERE site_id = (SELECT id FROM sites WHERE slug = 'cloutlabs');

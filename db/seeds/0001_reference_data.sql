-- AI model limits and task budgets for CloutLabs outreach. Safe to re-run.
INSERT INTO ai_models (key, provider, model_name, plan, rpm, rpd, tpm, tpd, safety_margin_pct, is_preview, enabled, fallback_key) VALUES
  ('groq:openai/gpt-oss-20b',  'groq', 'openai/gpt-oss-20b',  'free', 30, 1000, 8000, 200000, 10, false, true, NULL),
  ('groq:openai/gpt-oss-120b', 'groq', 'openai/gpt-oss-120b', 'free', 30, 1000, 8000, 200000, 10, false, true, NULL),
  ('groq:qwen/qwen3.8-27b',    'groq', 'qwen/qwen3.8-27b',    'free', 30, 1000, 8000, 200000, 10, true, true, 'groq:openai/gpt-oss-20b')
ON CONFLICT (key) DO UPDATE SET
  rpm = EXCLUDED.rpm,
  rpd = EXCLUDED.rpd,
  tpm = EXCLUDED.tpm,
  tpd = EXCLUDED.tpd,
  safety_margin_pct = EXCLUDED.safety_margin_pct,
  is_preview = EXCLUDED.is_preview,
  enabled = EXCLUDED.enabled,
  fallback_key = EXCLUDED.fallback_key;

DELETE FROM ai_task_budgets WHERE task NOT IN ('app_paragraph', 'reply_sort');

INSERT INTO ai_task_budgets (task, model_key, daily_tokens, est_tokens_per_call, priority, user_waiting, notes) VALUES
  ('app_paragraph', 'groq:openai/gpt-oss-120b', 120000, 1400, 2, false, 'Tailored creator-brand outreach drafts'),
  ('reply_sort', 'groq:qwen/qwen3.8-27b', 60000, 600, 1, false, 'Classification of brand replies')
ON CONFLICT (task) DO UPDATE SET
  model_key = EXCLUDED.model_key,
  daily_tokens = EXCLUDED.daily_tokens,
  est_tokens_per_call = EXCLUDED.est_tokens_per_call,
  priority = EXCLUDED.priority,
  user_waiting = EXCLUDED.user_waiting,
  notes = EXCLUDED.notes;

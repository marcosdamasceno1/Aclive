-- ═══════════════════════════════════════════════════════════════════════════
-- Agendamento pelo formulário
--
-- Rode DEPOIS de forms_and_lead_boards.sql e forms_fast_load.sql.
-- Pode rodar mais de uma vez.
--
-- - Eventos do calendário ganham horário (início/fim), o lead de origem e a
--   origem ("form").
-- - get_form_slots: horários livres e preenchidos de uma pergunta de agendamento de um
--   formulário publicado. Aberta ao visitante, mas devolve só "dia + hora
--   livre": nada sobre os compromissos da agência.
-- - book_form_slot: reserva o horário com trava (dois leads nunca pegam o
--   mesmo horário). Só o servidor (form-submit) executa.
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE public.calendar_events ADD COLUMN IF NOT EXISTS start_time TEXT;
ALTER TABLE public.calendar_events ADD COLUMN IF NOT EXISTS end_time   TEXT;
ALTER TABLE public.calendar_events ADD COLUMN IF NOT EXISTS lead_id    TEXT;
ALTER TABLE public.calendar_events ADD COLUMN IF NOT EXISTS source     TEXT;
ALTER TABLE public.calendar_events ADD COLUMN IF NOT EXISTS end_date   TEXT;
CREATE INDEX IF NOT EXISTS calendar_events_company_date ON public.calendar_events (company_id, date);

-- ── Profissionais da agenda (configuração da pergunta) ──────────────────────
-- Lista de ids dos profissionais que atendem. Vazia = agenda da agência
-- inteira (qualquer compromisso bloqueia).
CREATE OR REPLACE FUNCTION public.form_schedule_people(s JSONB)
RETURNS TEXT[]
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE
    WHEN jsonb_typeof(s -> 'assignees') = 'array' AND jsonb_array_length(s -> 'assignees') > 0
      THEN ARRAY(SELECT x ->> 'id' FROM jsonb_array_elements(s -> 'assignees') x
                 WHERE COALESCE(x ->> 'id', '') NOT IN ('', 'all') LIMIT 50)
    WHEN COALESCE(s ->> 'assignedTo', 'all') <> 'all' THEN ARRAY[s ->> 'assignedTo']
    ELSE ARRAY[]::TEXT[] END
$$;
REVOKE ALL ON FUNCTION public.form_schedule_people(JSONB) FROM PUBLIC, anon, authenticated;

-- ── Agenda do formulário: horários livres e preenchidos ─────────────────────
-- Aberta ao visitante, mas devolve só "dia + hora + livre/preenchido": nunca
-- o título, o dono ou qualquer detalhe dos compromissos da agência.
-- Com vários profissionais, o horário fica livre se pelo menos um estiver livre.
CREATE OR REPLACE FUNCTION public.get_form_slots(p_form_id UUID, p_question_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_company  TEXT;
  v_config   JSONB;
  q          JSONB;
  s          JSONB;
  tz         CONSTANT TEXT := 'America/Sao_Paulo';
  dur        INT;
  step       INT;
  wdays      INT[];
  m_start    INT;
  m_end      INT;
  b_start    INT;
  b_end      INT;
  notice     INT;
  maxd       INT;
  people     TEXT[];
  all_day    BOOLEAN;
  now_local  TIMESTAMP;
  d          DATE;
  m          INT;
  slot_s     TEXT;
  slot_e     TEXT;
  ev_who     TEXT[];
  ev_s       TEXT[];
  ev_e       TEXT[];
  free       BOOLEAN;
  pfree      BOOLEAN;
  p          TEXT;
  free_list  JSONB;
  busy_list  JSONB;
  result     JSONB := '[]'::jsonb;
  hm         CONSTANT TEXT := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
BEGIN
  SELECT f.company_id, f.config INTO v_company, v_config
  FROM public.forms f WHERE f.id = p_form_id AND f.status = 'published';
  IF v_company IS NULL THEN RETURN NULL; END IF;

  SELECT x INTO q FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(v_config -> 'questions') = 'array' THEN v_config -> 'questions' ELSE '[]'::jsonb END) x
  WHERE x ->> 'id' = p_question_id AND x ->> 'type' = 'schedule' LIMIT 1;
  IF q IS NULL THEN RETURN NULL; END IF;
  s := COALESCE(q -> 'schedule', '{}'::jsonb);

  dur    := GREATEST(10, LEAST(480, COALESCE(NULLIF(s ->> 'duration', '')::INT, 30)));
  step   := GREATEST(10, LEAST(480, COALESCE(NULLIF(s ->> 'interval', '')::INT, dur)));
  wdays  := CASE WHEN jsonb_typeof(s -> 'days') = 'array'
                 THEN ARRAY(SELECT jsonb_array_elements_text(s -> 'days')::INT) ELSE ARRAY[1,2,3,4,5] END;
  m_start := CASE WHEN COALESCE(s ->> 'start', '') ~ hm THEN split_part(s ->> 'start', ':', 1)::INT * 60 + split_part(s ->> 'start', ':', 2)::INT ELSE 540 END;
  m_end   := CASE WHEN COALESCE(s ->> 'end', '')   ~ hm THEN split_part(s ->> 'end', ':', 1)::INT * 60 + split_part(s ->> 'end', ':', 2)::INT ELSE 1080 END;
  b_start := CASE WHEN COALESCE(s ->> 'breakStart', '') ~ hm THEN split_part(s ->> 'breakStart', ':', 1)::INT * 60 + split_part(s ->> 'breakStart', ':', 2)::INT END;
  b_end   := CASE WHEN COALESCE(s ->> 'breakEnd', '')   ~ hm THEN split_part(s ->> 'breakEnd', ':', 1)::INT * 60 + split_part(s ->> 'breakEnd', ':', 2)::INT END;
  notice := GREATEST(0, LEAST(720, COALESCE(NULLIF(s ->> 'minNoticeHours', '')::INT, 2)));
  maxd   := GREATEST(1, LEAST(60, COALESCE(NULLIF(s ->> 'maxDays', '')::INT, 14)));
  people := public.form_schedule_people(s);
  all_day := COALESCE(s ->> 'blockAllDay', 'true') <> 'false';
  now_local := now() AT TIME ZONE tz;

  FOR i IN 0..maxd LOOP
    d := now_local::DATE + i;
    CONTINUE WHEN NOT (EXTRACT(ISODOW FROM d)::INT = ANY (wdays));

    -- Compromissos que tocam este dia (inclusive os de vários dias).
    -- Sem horário = dia inteiro (00:00–24:00).
    SELECT COALESCE(array_agg(COALESCE(NULLIF(e.assigned_to::TEXT, ''), 'all')), '{}'),
           COALESCE(array_agg(CASE WHEN COALESCE(e.start_time, '') ~ hm THEN e.start_time ELSE '00:00' END), '{}'),
           COALESCE(array_agg(CASE
             WHEN NOT COALESCE(e.start_time, '') ~ hm THEN '24:00'
             WHEN COALESCE(e.end_time, '') ~ hm AND e.end_time > e.start_time THEN e.end_time
             ELSE to_char(LEAST(e.start_time::TIME + INTERVAL '30 minutes', TIME '23:59'), 'HH24:MI') END), '{}')
      INTO ev_who, ev_s, ev_e
    FROM public.calendar_events e
    WHERE e.company_id::TEXT = v_company
      AND left(e.date::TEXT, 10) <= d::TEXT
      AND left(COALESCE(NULLIF(e.end_date::TEXT, ''), e.date::TEXT), 10) >= d::TEXT
      AND (COALESCE(e.start_time, '') ~ hm OR all_day)
      AND (cardinality(people) = 0
           OR COALESCE(NULLIF(e.assigned_to::TEXT, ''), 'all') = 'all'
           OR e.assigned_to::TEXT = ANY (people));

    free_list := '[]'::jsonb;
    busy_list := '[]'::jsonb;
    m := m_start;
    WHILE m + dur <= m_end LOOP
      slot_s := lpad((m / 60)::TEXT, 2, '0') || ':' || lpad((m % 60)::TEXT, 2, '0');
      slot_e := lpad(((m + dur) / 60)::TEXT, 2, '0') || ':' || lpad(((m + dur) % 60)::TEXT, 2, '0');
      -- Já passou (ou dentro da antecedência) e pausa: não aparecem
      IF (d + make_interval(mins => m)) >= now_local + make_interval(hours => notice)
         AND NOT (b_start IS NOT NULL AND b_end IS NOT NULL AND m < b_end AND m + dur > b_start) THEN
        IF cardinality(people) = 0 THEN
          free := TRUE;
          FOR k IN 1..COALESCE(array_length(ev_s, 1), 0) LOOP
            IF slot_s < ev_e[k] AND slot_e > ev_s[k] THEN free := FALSE; EXIT; END IF;
          END LOOP;
        ELSE
          free := FALSE;
          FOREACH p IN ARRAY people LOOP
            pfree := TRUE;
            FOR k IN 1..COALESCE(array_length(ev_s, 1), 0) LOOP
              IF ev_who[k] IN (p, 'all') AND slot_s < ev_e[k] AND slot_e > ev_s[k] THEN pfree := FALSE; EXIT; END IF;
            END LOOP;
            IF pfree THEN free := TRUE; EXIT; END IF;
          END LOOP;
        END IF;
        IF free THEN free_list := free_list || to_jsonb(slot_s);
        ELSE busy_list := busy_list || to_jsonb(slot_s); END IF;
      END IF;
      m := m + step;
    END LOOP;

    IF jsonb_array_length(free_list) + jsonb_array_length(busy_list) > 0 THEN
      result := result || jsonb_build_object('date', d::TEXT, 'slots', free_list, 'busy', busy_list);
    END IF;
  END LOOP;

  RETURN jsonb_build_object('days', result, 'duration', dur);
END $$;
REVOKE ALL ON FUNCTION public.get_form_slots(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_form_slots(UUID, TEXT) TO anon, authenticated, service_role;

-- ── Reserva com trava (só o servidor) ───────────────────────────────────────
-- Com vários profissionais, o compromisso vai para quem está livre naquele
-- horário, preferindo quem tem menos agendamentos do formulário no dia.
CREATE OR REPLACE FUNCTION public.book_form_slot(
  p_form_id UUID, p_question_id TEXT, p_date DATE, p_time TEXT,
  p_lead_id TEXT, p_title TEXT, p_description TEXT)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_company TEXT;
  v_config  JSONB;
  s         JSONB;
  slots     JSONB;
  dur       INT;
  v_end     TEXT;
  people    TEXT[];
  all_day   BOOLEAN;
  chosen    TEXT := 'all';
  chosen_nm TEXT := 'Todos';
  cand      TEXT;
  row_data  JSONB;
  cols      TEXT;
  hm        CONSTANT TEXT := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
BEGIN
  SELECT f.company_id, f.config INTO v_company, v_config
  FROM public.forms f WHERE f.id = p_form_id AND f.status = 'published';
  IF v_company IS NULL THEN RAISE EXCEPTION 'form_not_found'; END IF;

  -- Uma reserva por vez por agência: a checagem e a gravação são atômicas
  PERFORM pg_advisory_xact_lock(hashtext('form_slot:' || v_company));

  slots := public.get_form_slots(p_form_id, p_question_id);
  IF slots IS NULL OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(slots -> 'days') dd
    WHERE dd ->> 'date' = p_date::TEXT AND (dd -> 'slots') ? p_time
  ) THEN
    RAISE EXCEPTION 'slot_taken';
  END IF;

  SELECT x -> 'schedule' INTO s FROM jsonb_array_elements(v_config -> 'questions') x
  WHERE x ->> 'id' = p_question_id LIMIT 1;
  s := COALESCE(s, '{}'::jsonb);
  dur := (slots ->> 'duration')::INT;
  v_end := to_char(p_time::TIME + make_interval(mins => dur), 'HH24:MI');
  people := public.form_schedule_people(s);
  all_day := COALESCE(s ->> 'blockAllDay', 'true') <> 'false';

  IF cardinality(people) > 0 THEN
    chosen := NULL;
    FOR cand IN
      SELECT t.u FROM unnest(people) WITH ORDINALITY AS t(u, ord)
      ORDER BY (SELECT count(*) FROM public.calendar_events e
                WHERE e.company_id::TEXT = v_company AND e.source = 'form'
                  AND e.assigned_to::TEXT = t.u AND left(e.date::TEXT, 10) = p_date::TEXT), t.ord
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM public.calendar_events e
        WHERE e.company_id::TEXT = v_company
          AND left(e.date::TEXT, 10) <= p_date::TEXT
          AND left(COALESCE(NULLIF(e.end_date::TEXT, ''), e.date::TEXT), 10) >= p_date::TEXT
          AND COALESCE(NULLIF(e.assigned_to::TEXT, ''), 'all') IN (cand, 'all')
          AND (
            (COALESCE(e.start_time, '') ~ hm
              AND e.start_time < v_end
              AND (CASE WHEN COALESCE(e.end_time, '') ~ hm AND e.end_time > e.start_time THEN e.end_time
                        ELSE to_char(LEAST(e.start_time::TIME + INTERVAL '30 minutes', TIME '23:59'), 'HH24:MI') END) > p_time)
            OR (NOT COALESCE(e.start_time, '') ~ hm AND all_day))
      ) THEN
        chosen := cand; EXIT;
      END IF;
    END LOOP;
    IF chosen IS NULL THEN RAISE EXCEPTION 'slot_taken'; END IF;
    SELECT COALESCE(NULLIF(x ->> 'name', ''), 'Profissional') INTO chosen_nm
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s -> 'assignees') = 'array' THEN s -> 'assignees' ELSE '[]'::jsonb END) x
    WHERE x ->> 'id' = chosen LIMIT 1;
    chosen_nm := COALESCE(chosen_nm, NULLIF(s ->> 'assignedToName', ''), 'Profissional');
  END IF;

  row_data := jsonb_build_object(
    'id', gen_random_uuid()::TEXT,
    'company_id', v_company,
    'title', left(COALESCE(NULLIF(p_title, ''), 'Agendamento'), 200),
    'description', left(COALESCE(p_description, ''), 4000),
    'date', p_date::TEXT,
    'color', 'green',
    'created_by', 'form',
    'created_by_name', 'Formulário',
    'assigned_to', chosen,
    'assigned_to_name', chosen_nm,
    'priority', 'medium',
    'created_at', now(),
    'start_time', p_time,
    'end_time', v_end,
    'lead_id', p_lead_id,
    'source', 'form');

  -- Grava só as colunas que existem na tabela desta instalação
  SELECT string_agg(quote_ident(c.column_name), ', ') INTO cols
  FROM information_schema.columns c
  WHERE c.table_schema = 'public' AND c.table_name = 'calendar_events'
    AND row_data ? c.column_name;
  EXECUTE format('INSERT INTO public.calendar_events (%s) SELECT %s FROM jsonb_populate_record(NULL::public.calendar_events, $1)', cols, cols)
    USING row_data;

  RETURN row_data ->> 'id';
END $$;
REVOKE ALL ON FUNCTION public.book_form_slot(UUID, TEXT, DATE, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_form_slot(UUID, TEXT, DATE, TEXT, TEXT, TEXT, TEXT) TO service_role;

-- ── Formulário público: não expõe quem é o responsável pela agenda ──────────
CREATE OR REPLACE FUNCTION public.get_public_form(p_agency TEXT, p_slug TEXT)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'id', f.id,
    'name', f.name,
    'pixelId', f.pixel_id,
    'config', jsonb_build_object(
      'version', 1,
      'welcome', f.config -> 'welcome',
      'theme', f.config -> 'theme',
      'endings', f.config -> 'endings',
      'privacyText', f.config -> 'privacyText',
      'tracking', f.config -> 'tracking',
      'questions', COALESCE((
        SELECT jsonb_agg(
          (q - 'options' - 'schedule') ||
          CASE WHEN jsonb_typeof(q -> 'options') = 'array'
               THEN jsonb_build_object('options', (SELECT jsonb_agg(o - 'tagIds') FROM jsonb_array_elements(q -> 'options') o))
               ELSE '{}'::jsonb END ||
          CASE WHEN jsonb_typeof(q -> 'schedule') = 'object'
               THEN jsonb_build_object('schedule', (q -> 'schedule') - 'assignedTo' - 'assignedToName' - 'assignees')
               ELSE '{}'::jsonb END
          ORDER BY t.ord)
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f.config -> 'questions') = 'array' THEN f.config -> 'questions' ELSE '[]'::jsonb END)
             WITH ORDINALITY AS t(q, ord)
      ), '[]'::jsonb)
    )
  )
  FROM public.forms f
  JOIN public.companies c ON c.id::text = f.company_id
  WHERE c.slug = lower(p_agency) AND f.slug = lower(p_slug) AND f.status = 'published'
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.get_public_form(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_form(TEXT, TEXT) TO anon, authenticated;

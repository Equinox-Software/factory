-- Apply one channel's normalized Latin display name and factuality rating.
--
-- psql variables (pass with -v, e.g. -v channel_id=-100123 -v factuality=3):
--   channel_id     Bot API style channel id, e.g. -1002247871075
--   original_name  the name that was rated (display_name if set, else channel_name)
--   latin_name     the normalized Latin name, or '' when the name is already Latin
--   factuality     1-5
--   note           the factuality note (1-2 neutral English sentences)
--   posts_sampled  how many posts the rating read
--   model          the model that produced the rating, e.g. opencode/subq-savant-1.4-free
--
-- Never writes sources.rating or sources.reliability: those are the editors'
-- fields, not an automated assessment. Run inside a transaction and check the
-- row counts before committing.

begin;

-- Replace the display name only when it is still the one that was rated:
-- an editor may have fixed it in the meantime. With an empty latin_name
-- (already Latin) the update matches no row and changes nothing.
update sources
set display_name = :'latin_name'
where channel_id = :channel_id
  and :'latin_name' <> ''
  and coalesce(nullif(display_name, ''), channel_name) = :'original_name';

insert into mn_channel_analysis (
    channel_id, factuality, factuality_note, posts_sampled, model, analysed_at,
    latin_name, original_name, latin_at
)
values (
    :channel_id, :factuality, :'note', :posts_sampled, :'model', now(),
    nullif(:'latin_name', ''), :'original_name',
    case when :'latin_name' = '' then null else now() end
)
on conflict (channel_id) do update
set factuality = excluded.factuality,
    factuality_note = excluded.factuality_note,
    posts_sampled = excluded.posts_sampled,
    model = excluded.model,
    analysed_at = excluded.analysed_at,
    error = null,
    latin_name = coalesce(excluded.latin_name, mn_channel_analysis.latin_name),
    original_name = case when excluded.latin_name is null
                         then mn_channel_analysis.original_name
                         else excluded.original_name end,
    latin_at = coalesce(excluded.latin_at, mn_channel_analysis.latin_at);

commit;

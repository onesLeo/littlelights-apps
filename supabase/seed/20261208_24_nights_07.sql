-- 24 Nights to Bethlehem, Night 7 "Mary's Visitor": audio bedtime story.
-- DRAFT: not run. Run it only after this PR is merged and live (the post points at files this PR
-- adds under media/audio/ and media/printables/). It changes no existing post, table or setting.
-- publish_at is Night 7's own slot, Mon 7 Dec 2026 7:00 PM WITA (2026-12-07T19:00:00+08:00). That time has
-- already passed, so the story is visible on /listen as soon as this runs (no wait for 7:00 PM). It keeps
-- Night 7 ahead of Night 8 in the series order. To hold it for a later 7:00 PM WITA instead, change only
-- the publish_at value below and the publish_date field (and ask for a rebuild so the page is prerendered).
-- Insert only; the row is skipped if a post with this slug already exists.
-- Story, verse, prayer, goodnight, questions and word-to-know are copied word for word from
-- script.md and episode.json (the verse is Luke 1:30 WEB as spoken). desc and seo_title have no
-- source there and are proposed for Taman's approval.
insert into public.posts (type, status, publish_at, title, slug, show_on_today, fields, media_url, author_email)
select 'story', 'scheduled', '2026-12-07T19:00:00+08:00', 'Mary''s Visitor', 'marys-visitor-bedtime-story', false,
  $json${
 "series": "24 Nights to Bethlehem",
 "episode": 7,
 "narrator": "Mr. Ginting",
 "desc": "A calm Advent bedtime Bible story about the angel's visit to Mary, Luke 1:30, and a God who sees and loves every child, with a lullaby and a short prayer.",
 "seo_title": "Mary's Visitor | 24 Nights to Bethlehem #7",
 "file": "marys-visitor.f30044e3.mp3",
 "seconds": 249.0,
 "minutes": "4:09",
 "story": "Hi, little light… It's Advent story time. Are you all cosy? Let's take one big, slow breath in… and let it out. Tonight is night seven of twenty-four nights to Bethlehem. Have you ever had a big, happy surprise? Maybe a visitor knocked on your door? Tonight's story is about a very special visitor, with the most wonderful news. It's called… Mary's Visitor.\n\nEma snuggled under her quilt. First she peeked at her bean pot on the windowsill. Not yet. Then Mummy and Papa sat close beside her. \"Door number seven,\" said Mummy. Ema opened it… and inside was a tiny paper angel with soft, white wings. \"An angel!\" whispered Ema. She held it up high, and it seemed to fly. Can you hold up seven fingers, little one? One whole hand, and two more. \"Tonight, God sends a message to a young girl,\" said Mummy. \"Close your eyes, Ema… and imagine…\"\n\nEma closed her eyes… and now she was in a little town called Nazareth, long, long ago. The evening was calm. Birds were settling into the olive trees. In a small house, a young woman named Mary was busy with her work. Mary loved God, and she was going to marry a kind man named Joseph. Ema stood quietly by the door and watched. Can you be very, very quiet, like Ema? Shhh… just like that.\n\nThen, all at once, the little room filled with a soft, golden light. An angel named Gabriel stood there, shining and kind. Mary was surprised! But the angel spoke gently. The Bible says: \"The angel said to her, Don't be afraid, Mary, for you have found favor with God.\" Found favor means God was very pleased with Mary, and wanted to be kind to her. And then the angel shared the best news ever. Mary would have a baby boy… and His name would be Jesus!\n\nEma opened her eyes. \"Mummy, an angel came to visit Mary!\" \"Yes,\" said Mummy. \"God sent His messenger to a girl in a quiet little town. God sees every one of us, wherever we are.\" \"Christmas is coming!\" said Papa. \"Tomorrow, let's draw the angel visiting Mary.\" \"With golden light all around!\" said Ema. What about you, little one? If an angel brought you good news, how would you feel? God's news about Jesus is the best news of all.\n\nYou know, little one… God knows your name, and He sees you, just like He saw Mary. You don't have to be big or important. God loves you right where you are. Ema set her paper angel beside her bean pot. Then they all held hands.",
 "verse": "The angel said to her, Don't be afraid, Mary, for you have found favor with God.",
 "ref": "Luke 1:30",
 "translation": "WEB",
 "prayer": "Dear Jesus… thank You that God sees me and loves me. Thank You for coming to us. Amen.",
 "goodnight": "Goodnight, little light. Sleep tight. Seventeen more nights to go. 🌙",
 "questions": "What was behind door number seven?\nWhat did the angel tell Mary?\nHow would you feel if an angel brought you good news?",
 "word": "favor",
 "word_meaning": "God was very pleased with Mary and wanted to be kind to her",
 "timings": "media/audio/marys-visitor-timings.json",
 "timings_file": "marys-visitor-timings.json",
 "timings_info": "72 sentences, 470 words",
 "image": "media/audio/marys-visitor-cover.jpg",
 "image_width": 1200,
 "image_height": 630,
 "image_file": "cover-1200x630-scene.jpg",
 "printables": [
  {
   "title": "Colouring page",
   "file": "media/printables/marys-visitor-colouring-page.c053a0e0.pdf"
  },
  {
   "title": "Memory verse and question cards",
   "file": "media/printables/marys-visitor-verse-and-question-cards.25d3f998.pdf"
  }
 ],
 "publish_date": "2026-12-07"
}$json$::jsonb,
  'https://littlesaltandlight.com/media/audio/marys-visitor.f30044e3.mp3',
  (select author_email from public.posts where id = 38)
where not exists (select 1 from public.posts where slug = 'marys-visitor-bedtime-story')
returning id, slug, status, publish_at;
-- Check: select id, slug, status, publish_at, fields->>'minutes', fields->>'episode', jsonb_array_length(fields->'printables') from public.posts where slug = 'marys-visitor-bedtime-story';

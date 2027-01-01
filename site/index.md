---
layout: default
title: moelholm.com
description: Nicky Bass Mølholm - trail and ultra runner. Race reports, race data and training in one place.
stylesheets: ["/css/platform.css"]
scripts: ["/js/race-types.js", "/js/platform-core.js", "/js/platform-charts.js", "/js/dashboard.js"]
---
{% include platform_data.html training=true %}

{%- comment -%}Everything below is computed at build time.{%- endcomment -%}
{%- assign current_year = site.time | date: "%Y" -%}
{%- assign next_year = current_year | plus: 1 -%}
{%- assign today = site.time | date: "%Y-%m-%d" -%}
{%- assign empty_races = '' | split: '' -%}
{%- assign current_calendar_name = 'race_calendar_' | append: current_year | append: '.md' -%}
{%- assign next_calendar_name = 'race_calendar_' | append: next_year | append: '.md' -%}
{%- assign current_calendar = site.pages | where: "name", current_calendar_name | first -%}
{%- assign next_calendar = site.pages | where: "name", next_calendar_name | first -%}
{%- assign next_races = next_calendar.races | default: empty_races -%}
{%- assign merged_races = current_calendar.races | default: empty_races | concat: next_races -%}
{%- assign upcoming_races = merged_races | where: "status", "pending" | where_exp: "race", "race.date >= today" | sort: "date" -%}
{%- assign next_race = upcoming_races | first -%}
{%- assign upcoming_year = next_race.date | date: "%Y" | default: current_year -%}
{%- assign calendar_url = '/race-calendar-' | append: upcoming_year | append: '/' -%}
{%- assign posts = site.running | sort: 'date' | reverse -%}
{%- assign updates = site.toots | where_exp: 't', 't.is_meta != true' | sort: 'date' | reverse -%}

<div class="pf" data-dashboard>
  <section class="pf-hero pf-hero--photo" style="--hero-image: url('/img_running/frontpage.jpg')">
    <figure class="pf-hero-photo">
      <a class="spotlight" href="/img_running/frontpage.jpg" data-description="UTMB CCC 2024 · Chamonix" aria-label="Open the full photo">
        <img src="/img_running/frontpage.jpg" alt="Crossing the UTMB CCC 2024 finish line in Chamonix" width="666" height="1000">
      </a>
      <figcaption><i class="fa-solid fa-flag-checkered"></i> UTMB CCC 2024 · Chamonix</figcaption>
    </figure>
    <div class="pf-hero-text">
    <p class="pf-eyebrow"><span class="pf-dot"></span> My personal training platform</p>
    <h1 class="pf-title">Nicky Bass Mølholm</h1>
    <p class="pf-lead">Mostly running, a bit of everything else. My races, routes and training, all in one place.</p>
    <div class="pf-links">
      <a class="pf-chip-link pf-chip-link--strava" href="https://www.strava.com/athletes/89837533" target="_blank" rel="noopener"><i class="fa-brands fa-strava"></i> Strava</a>
      <a class="pf-chip-link pf-chip-link--utmb" href="https://utmb.world/en/runner/4879951.nicky.bassmolholm" target="_blank" rel="noopener"><i class="fa-solid fa-mountain"></i> UTMB</a>
      <a class="pf-chip-link pf-chip-link--itra" href="https://itra.run/RunnerSpace/m%C3%B8lholm.nicky.4633878" target="_blank" rel="noopener"><i class="fa-solid fa-shield"></i> ITRA</a>
      <a class="pf-chip-link pf-chip-link--duv" href="https://statistik.d-u-v.org/getresultperson.php?runner=2012387" target="_blank" rel="noopener"><i class="fa-solid fa-chart-line"></i> DUV</a>
    </div>
    </div>
  </section>

  <nav class="pf-tiles" aria-label="Explore the site">
    <a class="pf-tile" href="/races/"><i class="fa-solid fa-map-location-dot"></i><strong>Races</strong><small>{{ site.data.races.size }} races, routes and stats</small></a>
    <a class="pf-tile" href="/training/"><i class="fa-solid fa-chart-column"></i><strong>Training</strong><small>{{ site.data.training.size }} sessions in the last six months</small></a>
    <a class="pf-tile" href="{{ calendar_url }}"><i class="fa-regular fa-calendar-check"></i><strong>Race calendar</strong><small>{% if next_race %}Next: {{ next_race.title }}{% else %}Plans and results{% endif %}</small></a>
    <a class="pf-tile" href="/tags.html"><i class="fa-solid fa-tags"></i><strong>Tags</strong><small>Posts by race type and topic</small></a>
    <a class="pf-tile" href="/toots/"><i class="fa-brands fa-mastodon"></i><strong>Updates</strong><small>Latest from Mastodon</small></a>
    <a class="pf-tile" href="/running/"><i class="fa-solid fa-book-open"></i><strong>Posts</strong><small>{{ posts.size }} race reports and notes</small></a>
  </nav>

  <section class="pf-section" aria-labelledby="latest-heading">
    <header class="pf-section__head">
      <div>
        <p class="pf-scope pf-scope--latest">Latest</p>
        <h2 id="latest-heading">Training, updates and plans</h2>
      </div>
    </header>

    <div class="pf-grid pf-grid--even pf-latest">
      <article class="pf-panel">
        <header class="pf-panel__head"><h3>Hybrid training</h3><a class="pf-more" data-hybrid-month href="/training/"><span>Last month</span> <i class="fa-solid fa-arrow-right"></i></a></header>
        <div class="pf-donut" data-sports></div>
      </article>
      <article class="pf-panel">
        <header class="pf-panel__head"><h3><i class="fa-solid fa-person-running"></i> Latest training</h3><a class="pf-more" href="/training/">Training log <i class="fa-solid fa-arrow-right"></i></a></header>
        <ul class="pf-racelist pf-racelist--flat">
          {%- assign public_training = site.data.training | where: "public", true | where_exp: "a", "a.non_training != true" -%}
          {%- for t in public_training limit: 5 -%}
          {%- case t.sport -%}{%- when "strength", "workout" -%}{%- assign sport = "Strength" -%}{%- when "virtual_run" -%}{%- assign sport = "Treadmill" -%}{%- when "hiit", "hyrox" -%}{%- assign sport = "Conditioning (HYROX)" -%}{%- else -%}{%- assign sport = t.sport | replace: "_", " " | capitalize -%}{%- endcase -%}
          <li class="pf-racerow"><a class="pf-racerow__main" href="/training/?activity={{ t.id | url_encode }}"><span class="pf-racerow__date">{{ t.date | date: "%b %-d" }}</span><strong>{{ t.name | default: sport | escape }}</strong><small>{{ sport | escape }}{% if t.distance > 0 %} · {{ t.distance | divided_by: 1000.0 | round: 1 }} km{% endif %} · {{ t.elapsed | divided_by: 60 }} min{% if t.likes > 0 %} · <i class="fa-solid fa-thumbs-up"></i> {{ t.likes }}{% endif %}</small></a></li>
          {%- else -%}
          <li class="pf-empty">No public sessions available.</li>
          {%- endfor -%}
        </ul>
      </article>
      <article class="pf-panel">
        <header class="pf-panel__head"><h3><i class="fa-regular fa-calendar-check"></i> Upcoming races</h3><a class="pf-more" href="{{ calendar_url }}">Race calendar <i class="fa-solid fa-arrow-right"></i></a></header>
        <ul class="pf-racelist pf-racelist--flat">
          {%- for r in upcoming_races limit: 5 -%}
          <li class="pf-racerow"><a class="pf-racerow__main" href="{{ r.blog_url | default: r.url | default: calendar_url }}"{% if r.url and r.blog_url == nil %} target="_blank" rel="noopener"{% endif %}><span class="pf-racerow__date">{{ r.date | date: "%b %-d" }}</span><strong>{{ r.title }}</strong><small>{{ r.distance }}{% if r.tags.size > 0 %} · {{ r.tags | join: ", " }}{% endif %}</small></a></li>
          {%- else -%}
          <li class="pf-empty">Nothing planned yet.</li>
          {%- endfor -%}
        </ul>
      </article>
      <article class="pf-panel">
        <header class="pf-panel__head"><h3><i class="fa-solid fa-book-open"></i> Posts</h3><a class="pf-more" href="/running/">All posts <i class="fa-solid fa-arrow-right"></i></a></header>
        <ul class="pf-racelist pf-racelist--flat">
          {%- for p in posts limit: 5 -%}
          <li class="pf-racerow"><a class="pf-racerow__main" href="{{ p.url }}"><span class="pf-racerow__date">{{ p.date | date: "%b %-d" }}</span><strong>{{ p.title }}</strong><small>{{ p.content | strip_html | truncatewords: 14 }}</small></a></li>
          {%- endfor -%}
        </ul>
      </article>
      <article class="pf-panel">
        <header class="pf-panel__head"><h3><i class="fa-brands fa-mastodon"></i> Updates</h3><a class="pf-more" href="/toots/">All updates <i class="fa-solid fa-arrow-right"></i></a></header>
        <ul class="pf-racelist pf-racelist--flat">
          {%- for u in updates limit: 3 -%}
          {%- assign words = u.content | strip_html | strip_newlines | split: " " -%}
          <li class="pf-racerow"><a class="pf-racerow__main" href="/toots/#toot-{{ u.remote_url | split: "/" | last | escape }}"><span class="pf-racerow__date">{{ u.date | date: "%b %-d" }}</span><strong>{{ words | slice: 0, 12 | join: " " | escape }}</strong><small>{{ words | slice: 12, 28 | join: " " | escape }}</small></a></li>
          {%- endfor -%}
        </ul>
      </article>
    </div>
  </section>

  <section class="pf-section" aria-labelledby="total-heading">
    <header class="pf-section__head">
      <div>
        <p class="pf-scope pf-scope--total">All time</p>
        <h2 id="total-heading">Every race so far <span class="pf-range" data-total-range></span></h2>
      </div>
    </header>

    <div class="pf-kpis" data-total-kpis></div>

    <div class="pf-grid pf-grid--even">
      <article class="pf-panel">
        <header class="pf-panel__head"><h3>Race distance per year</h3></header>
        <div class="pf-chart" data-year-chart></div>
      </article>
      <article class="pf-panel">
        <header class="pf-panel__head"><h3><i class="fa-solid fa-stopwatch"></i> Personal records</h3></header>
        <div data-prs></div>
      </article>
    </div>
  </section>

  <section class="pf-section" aria-labelledby="season-heading">
    <header class="pf-section__head">
      <div>
        <p class="pf-scope pf-scope--season">Season</p>
        <h2 id="season-heading" data-season-title></h2>
      </div>
      <div class="pf-pills" role="group" aria-label="Select season" data-year-pills></div>
    </header>

    <div class="pf-kpis" data-season-kpis aria-live="polite"></div>

    <div class="pf-grid">
      <article class="pf-panel pf-panel--wide">
        <header class="pf-panel__head"><h3>Race distance per month</h3></header>
        <div class="pf-chart" data-season-chart></div>
      </article>
      <article class="pf-panel">
        <header class="pf-panel__head"><h3>Race mix</h3></header>
        <div class="pf-donut" data-season-mix></div>
        <p class="pf-note">Races and km per type - tap one to see the races. A race can count in more than one type.</p>
      </article>
    </div>

    <div class="pf-grid pf-grid--even">
      <article class="pf-panel">
        <header class="pf-panel__head"><h3><i class="fa-solid fa-trophy"></i> Best performances</h3></header>
        <ol class="pf-best" data-best></ol>
      </article>
      <article class="pf-panel">
        <header class="pf-panel__head"><h3><i class="fa-solid fa-flag-checkered"></i> Races</h3><a class="pf-more" href="/races/">Explore all <i class="fa-solid fa-arrow-right"></i></a></header>
        <ul class="pf-racelist" data-season-races></ul>
      </article>
    </div>
  </section>
</div>

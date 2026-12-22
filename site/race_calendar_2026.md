---
layout: default
title: Race Calendar 2026 - moelholm.com
permalink: /race-calendar-2026/
stylesheets: ["/css/races.css", "/css/race_status.css"]
body_class: race-calendar-page
eyebrow: Race calendar
heading: Race Calendar 2026
lead: The races I plan to participate in during 2026.
races:
  - date: "2026-01-10"
    title: "LNBK Ringkøbing Fjord - Winter Edition"
    distance: "100K"
    blog_url: "/blog/running/2026/01/11/race_ringkobingfjord"
    status: "completed"
  
  - date: "2026-02-01"
    title: "Eventyrsport VinterTrail Mols Bjerge"
    distance: "46K"
    tags: ["ultra", "trail"]
    url: "https://www.sportstiming.dk/event/17044"
    status: "cancelled"
  
  - date: "2026-03-14"
    title: "Grenaa Halvmarathon - 6 timers ULTRALØB 2026"
    distance: "6H"
    tags: ["ultra"]
    url: "https://ultralob.dk/grenaa-halvmarathon-6-timers-ultraloeb-2026/"
    blog_url: "/blog/running/2026/03/21/race_grenaa_6timers"
    status: "completed"
  
  - date: "2026-03-27"
    title: "Wayout Backyard Ultra"
    distance: "♾️"
    tags: ["ultra", "backyard", "trail"]
    url: "https://www.wayout.dk/wbu"
    blog_url: "/blog/running/2026/04/03/race_wayout_backyard_ultra"
    status: "completed"
  
  - date: "2026-04-12"
    title: "Skjern Bank Løbet"
    distance: "21K"
    tags: ["half"]
    url: "https://www.sportstiming.dk/event/17237"
    blog_url: "/blog/running/2026/04/24/race_skjern_bank_lobet"
    status: "completed"
  
  - date: "2026-05-10"
    title: "Copenhagen Marathon"
    distance: "42K"
    tags: ["marathon"]
    url: "https://copenhagenmarathon.dk"
    blog_url: "/blog/running/2026/05/24/race_copenhagen_marathon"
    status: "completed"
  
  - date: "2026-05-30"
    title: "24 Timer ved Havet"
    distance: "24H"
    tags: ["ultra"]
    url: "https://www.sportstiming.dk/event/16658"
    blog_url: "/blog/running/2026/06/17/race_24_timer_ved_havet"
    status: "completed"
  
  - date: "2026-06-14"
    title: "Bestseller Aarhus City Half"
    distance: "21K"
    tags: ["half"]
    url: "https://www.aarhusmotion.dk/event/293"
    blog_url: "/blog/running/2026/08/29/race_bestseller_aarhus_city_half"
    status: "completed"

  - date: "2026-08-06"
    title: "Lindknud Løbet"
    distance: "10K"
    url: "https://www.sportstiming.dk/event/18173"
    status: "cancelled"
  
  - date: "2026-09-12"
    title: "Mors 100 miles"
    distance: "160K"
    tags: ["ultra"]
    url: "https://my.raceresult.com/365611/info"
    blog_url: "/blog/running/2026/10/24/race_mors_100_miles"
    status: "completed"
  
  - date: "2026-09-27"
    title: "HCA Marathon"
    distance: "42K"
    tags: ["marathon"]
    url: "https://www.sportstiming.dk/event/16156"
    blog_url: "/blog/running/2026/10/24/race_hca_marathon"
    status: "completed"
  
  - date: "2026-10-31"
    title: "Kullamannen by UTMB"
    distance: "53K"
    tags: ["ultra", "trail"]
    url: "https://kullamannen.utmb.world/races/seventh-seal"
    blog_url: "/blog/running/2026/11/02/race_kullamannen_by_utmb_50k"
    status: "completed"
  
  - date: "2026-11-07"
    title: "Trollrun 6H"
    distance: "6H"
    tags: ["ultra"]
    url: "https://www.sportstiming.dk/event/17984"
    blog_url: "/blog/running/2026/11/10/race_trollrun_6h"
    status: "completed"

  - date: "2026-12-31"
    title: "FiT Nytårs Løbet/Walk 2026"
    distance: "21K"
    tags: ["half"]
    url: "https://my.raceresult.com/341683/home"
    status: "planned"
---

<div class="race-compact-list">
  {% for race in page.races %}
    {% include race_row.html date=race.date title=race.title distance=race.distance tags=race.tags url=race.url blog_url=race.blog_url status=race.status %}
  {% endfor %}
</div>

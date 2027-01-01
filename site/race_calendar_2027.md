---
layout: default
title: Race Calendar 2027 - moelholm.com
permalink: /race-calendar-2027/
stylesheets: ["/css/races.css", "/css/race_status.css"]
body_class: race-calendar-page
eyebrow: Race calendar
heading: Race Calendar 2027
lead: The races I plan to participate in during 2027.
races:
  - date: "2027-01-09"
    title: "LNBK Ringkøbing Fjord - Winter Edition"
    distance: "100K"
    tags: ["ultra"]
    url: "https://my.raceresult.com/423515/home"
    status: "pending"

  - date: "2027-01-23"
    title: "Keep Smiling LIGHT Run"
    distance: "1H"
    tags: []
    url: "https://www.sportstiming.dk/event/19913"
    status: "pending"

  - date: "2027-03-13"
    title: "Grenaa Halvmarathon - 6 timers ULTRALØB"
    distance: "6H"
    tags: ["ultra"]
    url: "https://facebook.com/events/s/grenaa-halvmarathon-6-timers-u/1252953832972654/"
    status: "pending"

  - date: "2027-03-25"
    title: "BIOTHERM HYROX Copenhagen - Doubles Men"
    distance: "8K"
    tags: ["hyrox"]
    url: "https://hyrox.com/event/hyrox-copenhagen/"
    status: "pending"

  - date: "2027-03-26"
    title: "Wayout Backyard Ultra"
    distance: "♾️"
    tags: ["ultra", "backyard", "trail"]
    url: "https://www.sportstiming.dk/event/18288"
    status: "cancelled"

  - date: "2027-03-27"
    title: "BIOTHERM HYROX Copenhagen - Open Men"
    distance: "8K"
    tags: ["hyrox"]
    url: "https://hyrox.com/event/hyrox-copenhagen/"
    status: "pending"

  - date: "2027-04-24"
    title: "Julsø Ultra Ad Libitum"
    distance: "100K"
    tags: ["ultra", "trail"]
    url: "https://www.sportstiming.dk/event/17780"
    status: "pending"

  - date: "2027-06-20"
    title: "Bestseller Aarhus City Half"
    distance: "21K"
    tags: ["half"]
    url: "https://www.aarhusmotion.dk/event/307"
    status: "pending"

  - date: "2027-09-03"
    title: "GOMU 48 hour World Championship"
    distance: "48H"
    tags: ["ultra"]
    url: "https://my.raceresult.com/341254/info"
    status: "pending"
---

<div class="race-compact-list">
  {% for race in page.races %}
    {% include race_row.html date=race.date title=race.title distance=race.distance tags=race.tags url=race.url blog_url=race.blog_url status=race.status %}
  {% endfor %}
</div>

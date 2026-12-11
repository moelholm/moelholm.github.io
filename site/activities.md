---
layout: default
title: Activities - moelholm.com
permalink: /activities/
stylesheets: ["/css/activities.css", "/css/platform.css"]
scripts: ["/js/paginate.js"]
eyebrow: Strava
heading: Activities
lead: All my training from the last six months on Strava. Commutes are left out.
---

{%- comment -%}
The list is the six-month training base (_data/training.json). The latest activities also exist in
the activities collection with description and local photos; those are merged in by Strava id.
Other activities link their photos straight from Strava's CDN.
{%- endcomment -%}
{% assign rich = site.activities | where_exp: 'a', 'a.is_meta != true' %}
{% if site.data.training.size > 0 %}
<div class="row list-cards" data-paginate="25">
	{% for t in site.data.training %}
		{% assign act = rich | where: 'id', t.id | first %}
		{% assign href = 'https://www.strava.com/activities/' | append: t.id %}
		{% assign anchor_id = 'activities-' | append: t.id %}
		{% assign title = t.name | default: t.sport %}
		{% assign date_text = t.date | append: ' ' | append: t.time %}

		{% assign type_tag = t.sport | downcase %}
		{% if t.sport == 'TrailRun' %}{% assign type_tag = 'trailrunning' %}{% endif %}
		{% if t.sport == 'Run' %}{% assign type_tag = 'running' %}{% endif %}
		{% if t.sport == 'WeightTraining' %}{% assign type_tag = 'strengthtraining' %}{% endif %}

		{% assign hours = t.moving | divided_by: 3600 %}
		{% assign minutes = t.moving | modulo: 3600 | divided_by: 60 | prepend: '0' | slice: -2, 2 %}
		{% capture facts %}
			<p class="activity-facts">
				{% if t.distance > 0 %}<span><i class="fa-solid fa-route"></i> {{ t.distance | divided_by: 1000.0 | round: 1 }} km</span>{% endif %}
				<span><i class="fa-regular fa-clock"></i> {{ hours }}:{{ minutes }}</span>
				{% if t.elevation > 0 %}<span><i class="fa-solid fa-mountain"></i> {{ t.elevation }} m</span>{% endif %}
			</p>
		{% endcapture %}

		{% assign kudos_badge = '' %}
		{% assign body_html = nil %}
		{% assign media_html = '' %}
		{% if act %}
			{% assign date_text = act.date | date: "%Y-%m-%d %H:%M" | append: " UTC" %}
			{% capture kudos_badge %}{% include engagement_badge.html count=act.kudos_count %}{% endcapture %}
			{% capture body_html %}
				{% assign desc = act.description | default: act.content %}
				{% if desc contains '<' %}{{ desc }}{% else %}{{ desc | markdownify }}{% endif %}
			{% endcapture %}
			{% assign body_html = body_html | replace: '<a ', '<a target="_blank" rel="noopener" ' %}
			{% if act.media and act.media.size > 0 %}
				{% capture media_html %}
					<div class="media-grid mt-2 spotlight-group">
						{% for m in act.media %}
							<img src="{{ m.thumb | default: m.url }}" data-src="{{ m.url }}" alt="{{ m.alt }}" class="spotlight media-thumb" loading="lazy" />
						{% endfor %}
					</div>
				{% endcapture %}
			{% endif %}
		{% endif %}
		{% if media_html == '' and t.photos and t.photos.size > 0 %}
			{% capture media_html %}
				<div class="media-grid mt-2 spotlight-group">
					{% for url in t.photos %}
						<img src="{{ url }}" data-src="{{ url }}" alt="Photo from {{ title | escape }}" class="spotlight media-thumb" loading="lazy" referrerpolicy="no-referrer" />
					{% endfor %}
				</div>
			{% endcapture %}
		{% endif %}

		{% capture extra_block %}
			{{ facts }}
			{{ media_html }}
			<div class="mt-1">{% include tag_chip.html name=type_tag size='sm' href='/tags#' %}</div>
		{% endcapture %}
		{% include card.html
			 id=anchor_id
			 title=title
			 href=href
			 badge_html=kudos_badge
			 body_html=body_html
			 date_text=date_text
			 cta_label="open"
			 cta_href=href
			 extra_html=extra_block
			 card_body_classes='py-2'
		%}
	{% endfor %}
</div>
{% else %}
<div class="row list-cards"><div class="col-md-12"><p>No activities found.</p></div></div>
{% endif %}

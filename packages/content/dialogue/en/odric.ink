=== greet ===
{ flag("aumen_ruined") and quest("q_looters") == 0 and flag("met_odric"):
    "And now [[looters]] in the burnt quarter, picking over the dead."
}
{ flag("met_odric"):
    "Back at the docks? The Kestrel sails whenever you've the fare."
- else:
    A thin man with ink-stained fingers looks up from a ledger of arrivals. "Welcome to [[aumen]], travellers. Odric, dockmaster. Mind your purses in the [[market]], and your feet near the edge."
    ~ setFlag("met_odric", true)
}
-> END

=== topic_name ===
"Odric. I count every soul who steps off a skyship, and most of the crates."
-> END

=== topic_job ===
"Dockmaster. I keep the ledger, the moorings and the peace, in that order. If you want [[passage]] home, the Kestrel is the ship."
-> END

=== topic_passage ===
"The Kestrel flies to Oljaer, one hundred and fifty crowns for your party. Say [[sail]] and I'll have the wings woken."
-> END

=== topic_sail ===
{ gold() < 150:
    "One hundred and fifty crowns, please. The Kestrel's drake eats more than you'd think."
    -> END
}
"Kestrel, wake your wings! Passengers for Oljaer."
~ sail("aumen_oljaer")
-> END

=== topic_aumen ===
"The biggest shard in the near drift: one city, end to end. The [[market]] is at the centre, where the roads meet. The docks are here on the sunward rim — or anti-sunward, depending on the hour."
-> END

=== topic_market ===
"Up the south road to the plaza. Saffa has the best stall and the worst prices."
-> END

=== topic_oljaer ===
"Little farming shard, back along the drift. Good wheat. Not much else, if you'll pardon me."
-> END

=== topic_bye ===
"Mind the edge."
-> END

=== topic_stranger ===
{ flag("crystal_aumen_seen") or flag("w_guard") or flag("w_saffa"):
    "A young woman, hooded, the night the monument went dark? Let me see the ledger." He runs an inky finger down the page. "Here. Off the Wyrmwind from Oljaer, five days ago. And out again four nights back, on the Lantern packet, one passenger, signed 'S. Vey'. Bound for [[far_lantern]]." He turns back a page. "And here, the same hand again: passage booked on the Skua, out to [[vesk_tor]], paid ahead and not yet sailed. Captain [[ysra]] will know more."
    ~ setFlag("trail_aumen", true)
    ~ setFlag("trail_vesk", true)
    { quest("q_vesk") == 0:
        ~ setQuest("q_vesk", 10)
    }
- else:
    "Every soul through these docks is in my ledger. Who are you looking for?"
}
-> END

=== topic_far_lantern ===
"Far Lantern, out on the long orbit — you'll see it some nights, a speck of lights. None of my ships fly there, but the Lantern packet's back in port this morning: ask [[hesk]], down the pier."
-> END

=== topic_ysra ===
"Master of the Skua, the ice-runner at the end of the pier. She flies the cold route to [[vesk_tor]]."
-> END

=== topic_vesk_tor ===
"The miners' shard, out on the wide orbit. Ore comes in from there every week, and lately folk go out. Ask [[ysra]]."
-> END

=== topic_looters ===
{ not flag("aumen_ruined"):
    "Looters? Not in my city."
    -> END
}
{ quest("q_looters") == 100:
    "The quarter's quiet. Folk have started going back for their things."
    -> END
}
{ quest("q_looters") == 20:
    "They're gone? Then the quarter's ours again." He pays out of the ledger box. "The city thanks you. What's left of it."
    ~ setQuest("q_looters", 100)
    -> END
}
"A gang, east of the plaza in the burnt streets, near the crater. Stripping the houses before the owners can get back. Some of them throw fire. Clear them out and the ledger box will pay."
{ quest("q_looters") == 0:
    ~ setQuest("q_looters", 10)
}
-> END

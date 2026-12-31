=== greet ===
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

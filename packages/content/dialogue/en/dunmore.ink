=== greet ===
{ flag("met_dunmore"):
    "Still here? The cold gets into the bones after a week."
- else:
    A heavy man wrapped in three coats squints at you from under a snow-crusted hood. "Off the Skua, are you? Welcome to [[vesk_tor]]. Dunmore, harbourmaster. Sign here, don't steal anything, and keep out of the guild's way."
    ~ setFlag("met_dunmore", true)
    ~ learn("vesk_tor")
    ~ learn("guild")
}
-> END

=== topic_name ===
"Dunmore. I've been harbourmaster since the Skua was an egg."
-> END

=== topic_job ===
"I count the ore out and the folk in. When you want to go back to the city, I'll wake the Skua for you: say [[passage]]."
-> END

=== topic_vesk_tor ===
"Quarries on the north slope, the [[guild]] hall in the middle, the mine under it all. And down here, the [[refugees]], more every week."
-> END

=== topic_guild ===
"The Miners' Guild. Harrow Vane's the master. They own the quarries, the mine, the Cold Hearth's licence, and the [[vault]]. They'd own the weather if they could work out how to charge for it."
-> END

=== topic_vault ===
"Behind the guild hall, cut into the rock. Ketter stands at the door all day. I wouldn't try it."
-> END

=== topic_refugees ===
"Aumen folk. Their sky's gone wrong and they came to ours. The guild won't hire them and won't feed them. There's a little one, [[pip]], who sees everything that happens on this shard."
-> END

=== topic_pip ===
"Runs round the camp by the docks. Sharp eyes. Ask her anything."
-> END

=== topic_stranger ===
"Strangers? You're the strangers. Ask the little one, [[pip]]. She watches the night ferries."
-> END

=== topic_passage ===
"Back to Aumen? Two hundred crowns and the Skua's yours for the night. Say [[sail]]."
-> END

=== topic_sail ===
{ gold() < 200:
    "Two hundred. The guild takes half and the drake takes the rest."
    -> END
}
"Skua! Passengers for the city!"
~ sail("vesk_tor_aumen")
-> END

=== topic_bye ===
"Mind the ice."
-> END

=== greet ===
{ flag("met_maelis"):
    "Back again? The Wyrmwind's wings are rested and ready."
- else:
    A weathered woman in a sky-blue coat leans on the rail of a pier that ends in nothing but air. Moored beside it, a sailing ship hangs over the void, great leathery wings folded along its flanks. "Captain Maelis, of the [[wyrmwind]]. If you're thinking of jumping — don't. If you're thinking of [[passage]], that's another matter."
    ~ setFlag("met_maelis", true)
}
{ quest("q_passage") == 0:
    ~ setQuest("q_passage", 10)
}
-> END

=== topic_name ===
"Maelis. Forty years under sail, and I've only fallen off twice."
-> END

=== topic_job ===
"I fly the ferry: Oljaer to [[aumen]] and back, whenever there's fare enough to feed the wings. Ask me about [[passage]]."
-> END

=== topic_wyrmwind ===
"Oak hull, linen sails, and a pair of drake's [[wings]] grafted at the beam. She's older than me and prettier than me, and she's never once dropped a passenger."
-> END

=== topic_wings ===
"The old shipwrights of Aumen bred the drakes and kept the wings. They beat slow and steady, and the sails steer. Don't ask me how they're still alive. I asked once, and the shipwright laughed for a week."
-> END

=== topic_passage ===
{
- quest("q_passage") == 100:
    "Aumen and back, any time. One hundred and fifty crowns for the lot of you, same as ever. Say [[sail]] when you're ready."
- else:
    "There's no other way off Oljaer, unless you've wings of your own. A day's sail across the drift to [[aumen]]. One hundred and fifty crowns for the lot of you, and I don't haggle. Say [[sail]] when you're ready."
    { quest("q_passage") < 20:
        ~ setQuest("q_passage", 20)
    }
}
-> END

=== topic_sail ===
{ gold() < 150:
    "One hundred and fifty crowns, friend. The wings don't beat for free. Folk in the village always have work for honest hands."
    -> END
}
"All aboard, then. Mind the gap — it's a long way down."
{ sail("oljaer_aumen"):
    { quest("q_passage") < 100:
        ~ setQuest("q_passage", 100)
    }
}
-> END

=== topic_aumen ===
"The city shard. Ten thousand souls, a market that never sleeps, and towers you can see from our edge on a clear night. Look out past the pier — the big one, lit like a lantern."
-> END

=== topic_shards ===
"Once it was all one world, the old songs say. Then it broke, and the pieces kept falling round the [[sun]] together. Oljaer's one of the small ones. Some are no bigger than a cottage; some have never had a soul on them."
-> END

=== topic_sun ===
"Small and fierce, right in the middle of everything. When Oljaer turns her face to it, that's day. When she turns her back, the sun's down under our rock, and that's night. Simple."
-> END

=== topic_oljaer ===
"Good folk. Small shard. Small news. You'll be wanting something bigger, I expect."
-> END

=== topic_bye ===
"Fair winds."
-> END

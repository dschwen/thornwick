=== greet ===
{ flag("met_wennick"):
    "Back again. The crows told me you would be."
- else:
    A wiry old man in a coat of patched furs squints at you over his fire. "Visitors. The crows said there'd be visitors. I'm Wennick."
    ~ setFlag("met_wennick", true)
}
-> END

=== topic_name ===
"Wennick. Once Warden's-Ward Wennick, when there were titles. Now just Wennick."
-> END

=== topic_job ===
"I watch. The woods, the crows, the [[barrow]]. Someone has to."
-> END

=== topic_barrow ===
{ quest("q_barrow") >= 20:
    "You have the key. The [[lever]] in the far hall opens the [[warden]]'s gate."
    -> END
}
"So Agathe sent you. Good. The barrow is the tomb of the [[warden]], laid there to guard the shard's [[crystal]] when the world broke. Something has woken him."
Wennick fumbles in his coat and holds out a green-bronze key.
* [Take the key]
    ~ give("barrow_key", 1)
    { quest("q_barrow") == 0:
        ~ setQuest("q_barrow", 10)
    }
    ~ setQuest("q_barrow", 20)
    "The entrance is on the hill above the mill. The gate to his hall opens with a [[lever]] in the far hall, the deepest one. Go with the light."
    -> END
* [Not yet]
    "When you're ready, then."
    -> END

=== topic_warden ===
"He was the shard's guardian, and the guardian's curse is that he cannot stop guarding. Lay him to rest, and tell Agathe."
-> END

=== topic_lever ===
"In the far hall of the barrow, as deep as it goes. Old mechanisms, but they turn."
-> END

=== topic_lights ===
-> topic_barrow

=== topic_bye ===
"The crows will watch you go."
-> END

=== topic_unknown ===
Wennick stares into the fire and says nothing.
-> END

=== topic_crystal ===
"Every shard has one. A heart-stone, the old wizards called it. When the world broke — the [[splintering]], a hundred years gone — every wizard alive worked a year without sleep to sink a stone into every shard that was left. The stones hold us on our paths round the sun. Big shards, big stones. Ours is small, and hidden — the Warden was laid in the barrow to guard it."
-> END

=== topic_splintering ===
"Before my grandmother's time the world was one, and then in one night it wasn't. Nobody agrees why. The wizards caught the pieces, set the [[crystal]]s, and the shards have kept their courses ever since. Until [[lately]]."
-> END

=== topic_lately ===
"The crows notice what folk don't. Three little rocks out past the pier struck each other last winter — you can see the rubble glitter at dusk. Shards don't wander. Not unless something is wrong with their [[crystal]]s."
-> END

=== topic_stranger ===
{ flag("crystal_oljaer_seen"):
    "Dimmed, you say? Then the lights over the barrow were never the Warden. The Warden woke because someone came for what he guards. Find out who came. Tam keeps the latest hours in the village; ask him. And whoever it was left this shard somehow — there's only one way off."
- else:
    "Strangers come on the ferry and go on the ferry. That's all Oljaer knows of strangers."
}
-> END

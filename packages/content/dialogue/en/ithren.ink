=== greet ===
{ flag("ending_help") or flag("ending_confront"):
    -> epilogue
}
{ flag("met_ithren"):
    "Ah. The ones who follow lights."
    { quest("q_gear") == 0:
        "If you have a moment, the lens [[gear]] has split again. And nobody has walked the lamp [[round]] since my knees gave out."
    }
- else:
    A stooped old man with ink on his fingers and a brass spyglass on a cord looks up from a ledger of star-charts. "Ithren. I keep the [[lantern]] — the tower, and the stone, and the records of the ones who built them. You've come a long way. I can see the Oljaer dust on your boots."
    ~ setFlag("met_ithren", true)
}
-> END

=== topic_name ===
"Ithren. Lamplighter, they call me. I was apprentice to the wizards when I was younger than you, and I am the last who remembers them, but one."
-> END

=== topic_job ===
"I keep the [[lantern]] and its log. And I watch the orbits. They are wrong, you know. All of them a little wrong, and ours most of all."
-> END

=== topic_lantern ===
"The wizards built it to watch the shards after the [[splintering]], and they set Far Lantern's [[crystal]] at its foot. Its lens gathers starlight at the dead of night; we used to bottle the dew that forms on it."
-> END

=== topic_crystal ===
"You've seen ours. Dark. Hers was the first she took — her own home's — and she wept doing it. I watched from the tower and I did not stop her."
-> END

=== topic_splintering ===
"I was nine. I remember the sound. Then a hundred wizards, working without sleep, and the shards slowly settling into their paths. They bound themselves to it, you know. That was the price."
-> END

=== topic_stranger ===
"You know who it is, or you would not be here. Sefa Vey. Corvin's girl. [[corvin]] Vey was the youngest of the wizards who set the crystals — the last one alive. He is dying of the [[wasting]], and she is trying to save him."
~ setFlag("w_ithren", true)
~ learn("sefa")
-> END

=== topic_sefa ===
"Clever, stubborn, frightened. She's at her father's bedside, in the blue-roofed house just past the tower. She will not be glad to see you."
-> END

=== topic_corvin ===
"The last of them. A hundred and some years, held together by the thread he spun into the crystals. Every wizard spent himself that way. The others are long gone."
-> END

=== topic_wasting ===
"Every wizard who set a crystal bound a thread of himself into it. Over a century the threads pulled them thin — the wasting. Crystal-power eases it for a day and feeds it for a week. Every stone she drains buys him a day and the world a little less time. She will not hear it from me."
{ flag("met_sefa"):
    "But there is another way. There is a [[cure]], if she'll let it be tried."
}
-> END

=== topic_cure ===
{ not flag("met_sefa"):
    "Speak with Sefa first. A cure no one will brew is no cure."
    -> END
}
"It's in the wizards' log, in Corvin's own hand: cut the thread instead of feeding it. Three things. [[starglass]] dew from the Lantern's lens, gathered in the dead of night. A root of [[heartsease]], to steady the heart while the thread lets go. And the ash of one who kept the oath to the end — the [[warden]] of Oljaer was one of them, you know. His urn lies in his barrow. Brewed by one of Corvin's blood. Bring Sefa all three."
{ quest("q_cure") == 0:
    ~ setQuest("q_cure", 10)
}
{ quest("q_shadow") < 90:
    ~ setQuest("q_shadow", 90)
}
-> END

=== topic_starglass ===
"Climb the Lantern and touch the lens between ten at night and four in the morning — Far Lantern's night, mind, not Oljaer's. The dew forms only then."
-> END

=== topic_heartsease ===
"A purple root. The Aumen markets sell it, when a certain young woman hasn't bought it all."
-> END

=== topic_warden ===
"Old Hallam. He kept Oljaer's stone so faithfully that he went on guarding it after he died. If you've laid him to rest, his urn will give up a little ash."
-> END

=== topic_bye ===
"Mind the orbits."
-> END

=== epilogue ===
~ setFlag("epi_ithren", true)
{ flag("ending_help"):
    Ithren is on the tower stair with his spyglass, and for once he is smiling. "Every stone is full again. I've measured them twice. Corvin came up the stair himself this morning — slowly, but on his own feet." He closes the ledger. "Go on. The drift is yours to wander now. Nothing in it is falling."
- else:
    Ithren stands at the foot of the tower, grey to the bone. "The stones are full. The orbits settle. I buried Corvin on the green, beside his wife." He looks at you for a long moment. "The sky is saved. I will write that down, because it is true. I will write the rest down too."
}
~ setFlag("epi_told", true)
-> END

=== topic_gear ===
{ quest("q_gear") == 100:
    "She turns as sweet as the day she was built."
    -> END
}
{ has("lens_gear", 1):
    He fits the new gear with fussy, loving care, and the great lens grinds round a full turn. "Perfect. Better than the original, and don't tell the original I said so."
    ~ take("lens_gear", 1)
    ~ setFlag("lens_fixed", true)
    ~ setQuest("q_gear", 100)
    -> END
}
{ quest("q_gear") == 10:
    "Two pieces of brass and an iron ingot, cast at a proper forge. Oljaer's smith has one."
    -> END
}
"The brass drive gear on the lens has split clean through. I have the scrap, but no forge. Cast me a new one: this brass, and an iron ingot, at any smithy's forge."
~ give("brass_scrap", 2)
~ setQuest("q_gear", 10)
-> END

=== topic_round ===
{ quest("q_round") == 100:
    "The lamps have never been so bright. Thank you."
    -> END
}
{ flag("round_done"):
    "All four, and on time. The folk will sleep easier." He presses coins into your hand.
    ~ setQuest("q_round", 100)
    -> END
}
{ quest("q_round") == 10:
    "Four lamps, between eight in the evening and two in the morning, Far Lantern time. Light them in any order."
    -> END
}
"Four lamps round the green and the path: two by the tower, one down the pier path, one by the Vey house. They need lighting between eight in the evening and two in the morning. My knees won't do the round any more."
~ setQuest("q_round", 10)
-> END

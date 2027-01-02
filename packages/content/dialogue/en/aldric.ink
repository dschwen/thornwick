// Aldric, warrior (ROADMAP 5): a guard turned out of Aumen's watch, drinking in Rook's
// tavern. He joins once the party has shown some nerve in the cellar.
=== greet ===
{ pflag("left_aldric"):
    Aldric keeps his eyes on his cup. "We're done. Find another shield."
    -> END
}
{ flag("met_aldric"):
    "Back again. Is it [[rats]] or something worth a sword?"
- else:
    A broad man with a soldier's haircut and no soldier's coat sits alone by the fire. "Aldric. Used to be Aumen's watch, until I said the wrong thing to the right captain. Now I drink Rook's ale and listen to the [[rats]] in her cellar."
    ~ setFlag("met_aldric", true)
}
-> END

=== topic_name ===
"Aldric of the Aumen watch. Former."
-> END

=== topic_job ===
"I guarded a city. Walls, gates, drunks. Then the crystal on the plaza started to flicker and I asked why, loudly. They gave me a boat ride and a kick."
-> END

=== topic_rats ===
{
- quest("q_rats") == 100:
    "You cleared the cellar. Rook's been smiling all day; it's unsettling." He sets down the cup. "Fine. You've nerve. If you want a shield at your side, say [[join]]."
- else:
    "Rats. I faced a sky-pirate boarding party once, and you want me down a ladder after rats? No. Clear it yourself, and then we'll talk."
}
-> END

=== topic_join ===
{ pflag("left_aldric"):
    "No. We're done."
    -> END
}
{ inParty("aldric"):
    "I'm right behind you."
    -> END
}
{ quest("q_rats") != 100:
    "Rats first. Show me you finish what you start."
    -> END
}
{ recruit("warrior"):
    He buckles on the sword he'd hung by the fire. "Good. I'm sick of this chair."
- else:
    "You've got a crowd already. I'll be here."
}
-> END

=== topic_stranger ===
"A girl with an Aumen accent, asking Rook about the old barrow. Polite. Tired. Coughing like the winter wards back home."
-> END

=== topic_bye ===
"Mind the ale; it's stronger than it looks."
-> END

=== topic_unknown ===
"I was a guard, not a scholar."
-> END

=== greet ===
{ flag("family_saved"):
    Nell has her arms round two dusty children and won't let go. "You got them out. You got them out."
    -> END
}
{ quest("q_trapped") == 90:
    Nell sits very still by the fire and doesn't look up.
    -> END
}
{ flag("met_nell"):
    "Please. The [[house]]."
- else:
    A woman with grey dust in her hair grabs your sleeve. "The old weaver's [[house]], in the Ropewalk streets, came down this morning. The Orrels are under it. I can hear them knocking. Please."
    ~ setFlag("met_nell", true)
}
-> END

=== topic_name ===
"Nell. I sold ribbons in the market, before."
-> END

=== topic_job ===
"Waiting. Everybody's waiting here."
-> END

=== topic_house ===
{ quest("q_trapped") >= 10:
    "Past the plaza, towards the crater, where the street bends. Three heaps of stone. Dig. Dig fast, the dust is thick."
    -> END
}
"Past the plaza, towards the crater, where the street bends. Three great heaps of stone. They can't have long, the dust is so thick." She presses your hand. "Two hours. Maybe less."
~ script("trapped_start")
-> END

=== topic_bel ===
"Bel Harrow? She was here the night of the fall, and then she wasn't. She kept saying she'd dropped her mother's locket up by the [[crater]] and she had to go back for it. I told her not to."
~ setFlag("w_nell_bel", true)
-> END

=== topic_crater ===
"Where the rock came down. Don't go near the edge, it still shifts."
-> END

=== topic_bye ===
"Go. Please go."
-> END

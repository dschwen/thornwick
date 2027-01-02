=== greet ===
{ pflag("met_tovin"):
    "Still here. Still counting."
    { quest("q_missing") == 0:
        "The [[list]] gets longer, not shorter."
    }
- else:
    A thin man in a scorched archivist's coat sits on a crate with a ledger on his knees, writing down names. "Tovin. I kept the city records. Now I keep a list of who got out." He doesn't look up. "Something fell on us out of a clear sky. Ask anyone. Ask the [[crater]]."
    ~ setPflag("met_tovin", true)
}
-> END

=== topic_name ===
"Tovin, of the Aumen archive. There isn't an archive any more."
-> END

=== topic_job ===
"Records. Deeds, births, the city's charter. All under the Ropewalk quarter now. All under the [[crater]]."
-> END

=== topic_crater ===
"The Anvil. That's what the pilots called it, the grey rock that kept our orbit company. It came down on the Ropewalk quarter at night. I saw it coming for an hour. Nobody could do anything." He finally looks up. "And at the bottom of the hole there are [[deeps]]. Cut stone. Stairs. Under our feet, all this time."
-> END

=== topic_deeps ===
{
- quest("q_ruin") == 0:
    "Tunnels, under the city, older than the city. The charter says Aumen was founded on 'the bound rock', and I always took that for poetry. If there's an answer to why the sky is falling, it's down there. I'm too old for stairs. You aren't."
    ~ setQuest("q_ruin", 10)
- quest("q_ruin") >= 40:
    "You've been down. Tell me about the [[founders]]."
- else:
    "Bottom of the crater, past the plaza. Mind what lives in the dark. Things have come up out of it at night."
}
-> END

=== topic_founders ===
{
- flag("founders_read") and not flag("ruin_told"):
    You tell him what the tablet said: every heart-stone bound to every other, the wizards giving up their own power to make the binding, and that whatever is drawn from one stone is drawn from all. He writes it down slowly, word for word.
    "So the Anvil fell because someone drank from a stone. Not ours, even — any of them." He closes the ledger. "Then whoever's doing it is pulling the whole sky down, one rock at a time. Thank you. Somebody had to know."
    ~ setFlag("ruin_told", true)
- flag("ruin_told"):
    "It's in the ledger now. The founders' own words, and ours after them."
- else:
    "Founders? The charter only names them 'the Concord'. If you find them, tell me."
}
-> END

=== topic_stranger ===
"A girl came through, before. Quiet. Stood by the heart-stone at night like she was warming her hands. Three days later, the sky fell."
-> END

=== topic_bye ===
"Mind the rubble."
-> END

=== topic_unknown ===
"Not in any record I kept."
-> END

=== topic_list ===
{ quest("q_missing") == 100:
    "One name off the list. You can't know what that means."
    -> END
}
{ quest("q_missing") >= 40 or (quest("q_missing") >= 20 and has("bel_locket", 1) and flag("bel_found")):
    You give him the locket, and tell him where Bel is. Tovin opens it with shaking fingers, and draws a line through one name, carefully, with a ruler. "Alive. On Vesk Tor." He looks up, and for the first time he is smiling. "One off the list."
    ~ take("bel_locket", 1)
    ~ setQuest("q_missing", 100)
    -> END
}
{ quest("q_missing") > 0:
    "Bel Harrow. Ask at the camp. Someone must have seen her."
    -> END
}
"Sixty-one names that nobody has seen since the fall. I can't look for them and keep the list too." He taps one. "Bel Harrow, rope-walk girl. Her friends are in the camp. Ask them about [[bel]]."
~ setQuest("q_missing", 10)
-> END

=== topic_bel ===
-> topic_list

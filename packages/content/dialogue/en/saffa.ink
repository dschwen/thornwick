=== greet ===
{ flag("ending_help") or flag("ending_confront"):
    -> epilogue
}
{ flag("met_saffa"):
    "Back for more? Wise. Prices only go up."
- else:
    A woman in saffron silks spreads her arms over a stall heaped with potions and gear. "Saffa's goods! Brought in by skyship from every shard in the drift. [[trade]]?"
    ~ setFlag("met_saffa", true)
}
-> END

=== topic_name ===
"Saffa. Remember it. Everyone in [[aumen]] does."
-> END

=== topic_job ===
"I buy from the skyships and sell to everyone else. Ask to [[trade]]."
-> END

=== topic_trade ===
"Have a look, have a look."
~ shop()
-> END

=== topic_aumen ===
"Busiest shard in the drift. If it's for sale anywhere, it's for sale here — mostly at my stall."
-> END

=== topic_bye ===
"Come back richer!"
-> END

=== topic_stranger ===
{ flag("crystal_aumen_seen") or flag("w_guard"):
    "Oh, I remember her. She bought every root of moonwort I had, and heartsease, and a vial of grave-salt — remedies for the wasting sickness, every one. Paid in raw crystal, still warm to the touch. I didn't ask; I'm a trader, not a magister. Whoever she's buying for, they're very sick."
    ~ setFlag("w_saffa", true)
- else:
    "I see a thousand faces a day, friend. Be specific."
}
-> END

=== topic_heartsease ===
{ quest("q_cure") >= 10 and not flag("heartsease_sold"):
    "Heartsease? That girl took every root I had — nearly. I keep one back for myself; a trader learns to." She weighs you up. "Forty crowns, and it's yours."
    { gold() >= 40:
        ~ pay(40)
        ~ give("heartsease", 1)
        ~ setFlag("heartsease_sold", true)
    - else:
        "Forty, friend. Come back when you have it."
    }
- else:
    "Sold out, I'm afraid. A whole crate went to one buyer."
}
-> END

=== epilogue ===
~ setFlag("epi_saffa", true)
{ flag("ending_help"):
    "Customers! And a sky that stays where it's put — good for business." Saffa winks. "I've a new line: lamps lit with honest oil. The Vey girl's idea. She says nobody should need a crystal to see by."
- else:
    "Business is business," Saffa says, a little too brightly. "Steady sky, steady prices." She lowers her voice. "You'll not hear me say a word against how it was done. Not in this market."
}
-> END

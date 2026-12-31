=== greet ===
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

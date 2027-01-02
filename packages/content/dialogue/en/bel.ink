=== greet ===
{ flag("met_bel"):
    "Tell Tovin I'm well. Tell him I'm sorry."
- else:
    A young woman in a patched blue shawl looks up from the fire. "You've come from Aumen? Is it— is it still standing?"
    ~ setFlag("met_bel", true)
}
{ has("bel_locket", 1) and not flag("bel_found"):
    You hold out the locket. She goes white, then laughs and cries at once. "Mother's locket. I went back for it, and then the ground moved, and I just ran, all the way to the ferry." She closes your hand round it. "Take it to [[tovin]]. It's how he'll know it's really me."
    ~ setFlag("bel_found", true)
}
-> END

=== topic_name ===
"Bel. Bel Harrow. From the rope-walk in Aumen."
-> END

=== topic_job ===
"I twist rope. Vesk Tor needs a lot of rope."
-> END

=== topic_tovin ===
"The archivist. He writes everybody down. I should have told him I was going."
-> END

=== topic_bye ===
"Safe skies."
-> END

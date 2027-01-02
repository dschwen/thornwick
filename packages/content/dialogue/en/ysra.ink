=== greet ===
{ flag("met_ysra"):
    "The Skua's ice is chipped off and her wings are warm. Flying out to the ice?"
- else:
    A wiry woman in furs and a flier's cap stamps her boots on the pier. Moored beside her is a narrow white skyship, its wings rimed with frost. "Ysra, master of the [[skua]]. I run the cold route, out to [[vesk_tor]]. Folk call it the long way to nowhere."
    ~ setFlag("met_ysra", true)
    ~ learn("vesk_tor")
}
-> END

=== topic_name ===
"Ysra. Just the one name. It's short so it doesn't freeze."
-> END

=== topic_job ===
"I fly ore in and folk out. Lately it's been folk in: every other passenger's from the city with nowhere else to go. [[passage]] is two hundred crowns."
-> END

=== topic_skua ===
"Ice-runner. Her drake was hatched on Vesk Tor and doesn't feel the cold. She's slow, but she's never once been late."
-> END

=== topic_vesk_tor ===
"A mountain with a town stuck to it. The Miners' Guild runs it, and they run it tight. If you go, mind the guild and don't touch their [[vault]]."
-> END

=== topic_vault ===
"The guild keeps their heart-stone locked in the mountain. Nobody sees it but Harrow Vane and the guards. Which is how they like it."
-> END

=== topic_stranger ===
{ flag("trail_vesk"):
    "A hooded girl with a satchel, booked under 'S. Vey'? Paid ahead and hasn't sailed yet. Whoever she is, she's not in a hurry. Or she's waiting for something."
- else:
    "I see a lot of hoods. It's cold where I'm going."
}
-> END

=== topic_passage ===
"Two hundred crowns, eleven hours, and bring a coat. Say [[sail]]."
-> END

=== topic_sail ===
{ gold() < 200:
    "Two hundred crowns. The Skua eats fish by the barrel."
    -> END
}
"Cast off! Wings up!"
~ sail("aumen_vesk_tor")
-> END

=== topic_bye ===
"Keep warm."
-> END

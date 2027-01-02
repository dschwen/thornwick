=== greet ===
{ flag("w_ketter"):
    Ketter won't meet your eye. "It's open. Go on, then."
    -> END
}
{ flag("met_ketter"):
    "Still no. Nobody passes."
- else:
    A big guard in a steel cap stands in front of an iron door cut straight into the rock. "That's the [[vault]]. Nobody passes without Master Vane's seal. Nobody."
    ~ setFlag("met_ketter", true)
}
-> END

=== topic_name ===
"Ketter. Vault guard, twelve years."
-> END

=== topic_job ===
"I stand here. I keep people out. I'm very good at it."
-> END

=== topic_vault ===
"Iron door, stone walls, the heart-stone at the back. Nobody's been in since the assay."
-> END

=== topic_stranger ===
{ flag("w_pip"):
    -> confess
}
"I've seen no strangers. I see the door."
-> END

=== topic_lady ===
{ flag("w_pip"):
    -> confess
}
"What lady?"
-> END

=== confess ===
He looks down the street, then back at the door, and all the starch goes out of him. "The little one saw, did she." He opens his fist: a chip of crystal, glowing faintly. "She paid me in this. A grey cloak, a soft voice. She said she only needed to see the stone. She said she'd be back." He swallows. "Go in, if you're going. I won't stop you."
~ setFlag("w_ketter", true)
~ setFlag("vault_open", true)
~ learn("sefa")
-> END

=== topic_bye ===
"Move along."
-> END

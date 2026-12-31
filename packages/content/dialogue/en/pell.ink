=== greet ===
A freckled youth in an oversized coat is mending a wing-strap. "Pell, Hesk's mate. I fly the [[gannet]] back to [[aumen]] for whoever needs it. Three hundred crowns — say [[sail]]."
-> END

=== topic_name ===
"Pell. Hesk says I'll make captain in ten years. I say five."
-> END

=== topic_job ===
"I take the Gannet back to Aumen. Say [[sail]] when you're ready."
-> END

=== topic_gannet ===
"She's a good ship. She bites, though."
-> END

=== topic_aumen ===
"The big city. Fourteen hours, if the wind holds."
-> END

=== topic_sail ===
{ gold() < 300:
    "Three hundred crowns. Hesk'll skin me otherwise."
    -> END
}
"Off we go, then!"
~ sail("far_lantern_aumen")
-> END

=== topic_bye ===
"See you on the pier."
-> END

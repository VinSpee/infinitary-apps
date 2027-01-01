A batch hold in a project's record takes the optional `mergedUnknown`: the host merged the batch's pull request at a version the record cannot name, so which changes went in is not known.
An open batch takes the optional `earlierCommits`: each earlier version of its branch with its changes and the commit each had in it.
The batches view's open batch hold takes the same optional `mergedUnknown`, which the Batches panel and Settings show as a merge at an unknown version whose Try again puts the changes back in line.
A side without the change sends and reads neither, and shows such a hold as a refused merge with the hold's own words.

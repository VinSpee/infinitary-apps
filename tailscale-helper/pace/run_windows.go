package pace

import (
	"fmt"
	"os"
)

func run(_, _ []string, ended func()) int {
	ended()
	fmt.Fprintln(os.Stderr, "On Windows the run's own script starts the program")
	return 2
}

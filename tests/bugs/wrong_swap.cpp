#include <algorithm>
#include <iostream>
#include <vector>
int main() {
    std::vector<int> a{1, 4, 7};
    int last = 1; // Bug: the last index is 2.
    std::swap(a[0], a[last]);
    int answer = a[0];
    std::cout << answer << '\n';
}

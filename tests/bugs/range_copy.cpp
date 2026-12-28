#include <iostream>
#include <vector>
using namespace std;

int main() {
    vector<int> a{3};
    for (int x : a) x += 2; // Bug: the update changes a copy.
    int answer = a[0];
    cout << answer << '\n';
}
